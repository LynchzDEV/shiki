import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Browser, Page } from 'playwright'

import { createApp } from '../server/index'

const chromiumPath = process.env.CHROMIUM_PATH ?? (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined)
const CHAT = 'c-live'
const OTHER = 'c-two'
const chart = { role: 'assistant', kind: 'text', jobId: 'c-chart', text: 'Here:\n\n```html\n<!doctype html><h1>Sales</h1>\n```' }
const threadOf = (id: string, preview: boolean) => ({
  messages: [...(preview ? [{ role: 'user', kind: 'prompt', jobId: 'c-chart', ts: 900, text: 'Chart sales', web: true }, chart] : []), { role: 'user', kind: 'prompt', jobId: id, ts: 1000, text: 'Write a long story' }],
  versions: {}, branchPoints: [], running: true, live: { jobId: id, offset: 0, partial: false },
})
const jobsOf = (id: string, preview: boolean) => ({ jobs: [...(preview ? [{ id: 'c-chart', threadRoot: id, purpose: 'chat', engine: 'claude', cwd: '/tmp', label: 'chart', status: 'done', startedAt: 900, endedAt: 950 }] : []), { id, threadRoot: id, purpose: 'chat', engine: 'claude', cwd: '/tmp', label: 'story', status: 'running', startedAt: 1000, endedAt: null }] })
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

  async function streamingChat(deltaMs: number, preview = false, opening = 60): Promise<Page> {
    const page = await browser!.newPage({ viewport: { width: 1000, height: 600 } })
    await page.addInitScript(() => {
      const sources: Array<{ onmessage: ((event: { data: string }) => void) | null }> = []
      Object.assign(window, {
        sources,
        EventSource: class { onmessage = null; onerror = null; constructor() { sources.push(this) } close(): void {} },
        push: (text: string) => sources.at(-1)?.onmessage?.({ data: JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } }) }),
      })
    })
    for (const id of [CHAT, OTHER]) {
      await page.route(`**/api/jobs/${id}/thread*`, route => route.fulfill({ json: threadOf(id, preview && id === CHAT) }))
      await page.route(`**/api/jobs?chat=${id}`, route => route.fulfill({ json: jobsOf(id, preview && id === CHAT) }))
      await page.route(`**/api/jobs/${id}/queue`, route => route.fulfill({ json: { items: [] } }))
    }
    await page.goto(`${base}/?chat=${CHAT}`)
    await page.waitForFunction(() => (window as unknown as { sources: unknown[] }).sources.length > 0)
    await page.evaluate(({ text, times }) => (window as unknown as { push(text: string): void }).push(`${text.repeat(times)}\n\n`), { text: sentence, times: opening })
    await sleep(400)
    if (deltaMs > 0) {
      await page.evaluate(({ text, ms }) => { setInterval(() => (window as unknown as { push(text: string): void }).push(text), ms) }, { text: sentence, ms: deltaMs })
      await sleep(500)
    }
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

  test.skipIf(chromiumPath === undefined)('opening another chat right after a small scroll up starts it following', async () => {
    const page = await streamingChat(20)
    try {
      await page.mouse.wheel(0, -30)
      await page.evaluate(() => dispatchEvent(new CustomEvent('quiet:open-chat', { detail: 'c-two' })))
      await page.waitForFunction(() => (window as unknown as { sources: unknown[] }).sources.length > 1)
      await page.evaluate(text => (window as unknown as { push(text: string): void }).push(`${text.repeat(60)}\n\n`), sentence)
      await sleep(500)
      expect(Math.max(...await samples(page, gap))).toBeLessThan(5)
    } finally {
      await page.close()
    }
  }, 20_000)

  test.skipIf(chromiumPath === undefined)('opening a finished long chat right after a scroll up lands where opening it plainly does', async () => {
    const done = 'c-done'
    const long = { messages: [{ role: 'user', kind: 'prompt', jobId: done, ts: 900, text: 'Tell it all' }, { role: 'assistant', kind: 'text', jobId: done, text: `${sentence.repeat(200)}\n\nThe end.` }], versions: {}, branchPoints: [], running: false, live: null }
    const openDone = async (afterScrollUp: boolean): Promise<number> => {
      const page = await streamingChat(20)
      try {
        await page.route(`**/api/jobs/${done}/thread*`, route => route.fulfill({ json: long }))
        await page.route(`**/api/jobs?chat=${done}`, route => route.fulfill({ json: { jobs: [{ id: done, threadRoot: done, purpose: 'chat', engine: 'claude', cwd: '/tmp', label: 'all', status: 'done', startedAt: 900, endedAt: 950 }] } }))
        await page.route(`**/api/jobs/${done}/queue`, route => route.fulfill({ json: { items: [] } }))
        await page.evaluate(({ id, scrollUp }) => {
          if (scrollUp) document.querySelector('.stage')!.dispatchEvent(new WheelEvent('wheel', { deltaY: -30 }))
          dispatchEvent(new CustomEvent('quiet:open-chat', { detail: id }))
        }, { id: done, scrollUp: afterScrollUp })
        await page.waitForSelector(`[data-turn="${done}"][data-part="reply"]`)
        await sleep(600)
        return await top(page)
      } finally {
        await page.close()
      }
    }
    const plain = await openDone(false)
    expect(plain).toBeGreaterThan(4000)
    expect(await openDone(true)).toBe(plain)
  }, 30_000)

  async function finishedChat(imageDelayMs: number, lastReply = `${sentence.repeat(8)}\n\nThat is all.`, loading: { threadDelayMs: number; meanwhile: (page: Page) => Promise<void> } | null = null): Promise<Page> {
    const done = 'c-shot'
    const thread = {
      messages: [
        { role: 'user', kind: 'prompt', jobId: done, ts: 900, text: 'Tell it all' },
        { role: 'assistant', kind: 'text', jobId: done, text: `${sentence.repeat(120)}\n\nThe end.` },
        { role: 'user', kind: 'prompt', jobId: 'j2', ts: 1000, text: 'And this one?', images: ['chart.svg'] },
        { role: 'assistant', kind: 'text', jobId: 'j2', text: lastReply },
      ],
      versions: {}, branchPoints: [], running: false, live: null,
    }
    const finished = (id: string, at: number) => ({ id, threadRoot: done, purpose: 'chat', engine: 'claude', cwd: '/tmp', label: id, status: 'done', startedAt: at, endedAt: at + 50 })
    const page = await browser!.newPage({ viewport: { width: 1000, height: 600 } })
    await page.route(`**/api/jobs/${done}/thread*`, async route => { await sleep(loading?.threadDelayMs ?? 0); await route.fulfill({ json: thread }) })
    await page.route(`**/api/jobs?chat=${done}`, route => route.fulfill({ json: { jobs: [finished(done, 900), finished('j2', 1000)] } }))
    await page.route(`**/api/jobs/${done}/queue`, route => route.fulfill({ json: { items: [] } }))
    await page.route('**/api/jobs/j2/images/0', async route => { await sleep(imageDelayMs); await route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect width="400" height="300" fill="teal"/></svg>' }) })
    await page.goto(`${base}/?chat=${done}`)
    if (loading !== null) await loading.meanwhile(page)
    await page.waitForSelector('[data-turn="j2"][data-part="reply"]')
    return page
  }

  test.skipIf(chromiumPath === undefined)('opening a finished chat lands exactly at the bottom, even when an image loads after it opens', async () => {
    const page = await finishedChat(600)
    try {
      await page.waitForFunction(() => document.querySelector<HTMLImageElement>('.chat-shot')?.complete === true && document.querySelector<HTMLImageElement>('.chat-shot')!.naturalHeight > 0)
      await sleep(300)
      expect(await gap(page)).toBeLessThanOrEqual(1)
    } finally {
      await page.close()
    }
  }, 20_000)

  test.skipIf(chromiumPath === undefined)('a reader who scrolls up while a finished chat settles is not pulled back down', async () => {
    const page = await finishedChat(800)
    try {
      await sleep(200)
      await page.mouse.move(500, 300)
      await page.mouse.wheel(0, -400)
      await page.waitForFunction(() => document.querySelector<HTMLImageElement>('.chat-shot')?.complete === true && document.querySelector<HTMLImageElement>('.chat-shot')!.naturalHeight > 0)
      await sleep(300)
      expect(await gap(page)).toBeGreaterThan(200)
    } finally {
      await page.close()
    }
  }, 20_000)

  test.skipIf(chromiumPath === undefined)('a wheel turn while a chat is still loading neither keeps it at the top nor jumps it later', async () => {
    const page = await finishedChat(900, undefined, {
      threadDelayMs: 500,
      meanwhile: async (page) => { await sleep(100); await page.mouse.move(500, 300); await page.mouse.wheel(0, -200) },
    })
    try {
      await sleep(100)
      expect(await gap(page)).toBeLessThanOrEqual(1)
      await imageLoaded(page)
      await sleep(300)
      expect(await gap(page)).toBeLessThanOrEqual(1)
    } finally {
      await page.close()
    }
  }, 20_000)

  const imageLoaded = (page: Page) => page.waitForFunction(() => document.querySelector<HTMLImageElement>('.chat-shot')?.complete === true && document.querySelector<HTMLImageElement>('.chat-shot')!.naturalHeight > 0)

  test.skipIf(chromiumPath === undefined)('a settled chat moved by something other than the reader, then resized, stays where it was moved', async () => {
    const page = await finishedChat(0)
    try {
      await imageLoaded(page)
      await sleep(300)
      expect(await gap(page)).toBeLessThanOrEqual(1)
      await page.evaluate(() => document.querySelector('[data-turn="c-shot"][data-part="prompt"]')!.scrollIntoView())
      await sleep(400)
      await page.setViewportSize({ width: 1000, height: 540 })
      await sleep(400)
      expect(await gap(page)).toBeGreaterThan(1000)
    } finally {
      await page.close()
    }
  }, 20_000)

  test.skipIf(chromiumPath === undefined)('a reader who wheels back down and stops short of the end is not snapped to it', async () => {
    const page = await finishedChat(0)
    try {
      await imageLoaded(page)
      await sleep(300)
      await page.mouse.move(500, 300)
      await page.mouse.wheel(0, -600)
      await sleep(600)
      await page.mouse.wheel(0, 560)
      await sleep(800)
      const short = await gap(page)
      expect(short).toBeGreaterThan(20)
      expect(short).toBeLessThan(80)
    } finally {
      await page.close()
    }
  }, 20_000)

  test.skipIf(chromiumPath === undefined)('clicking Run preview at the end of a settled chat leaves the card where it was', async () => {
    const page = await finishedChat(0, 'Here:\n\n```html\n<!doctype html><h1>Sales</h1>\n```')
    try {
      await imageLoaded(page)
      await sleep(300)
      const head = () => page.evaluate(() => Math.round(document.querySelector('[data-turn="j2"][data-part="reply"] .code-head')!.getBoundingClientRect().top))
      const before = await head()
      await page.locator('[data-turn="j2"][data-part="reply"] .preview-run').click()
      await sleep(500)
      expect(await page.locator('[data-turn="j2"][data-part="reply"] iframe').count()).toBe(1)
      expect(Math.abs(await head() - before)).toBeLessThanOrEqual(2)
    } finally {
      await page.close()
    }
  }, 20_000)

  test.skipIf(chromiumPath === undefined)('pressing an earlier preview\'s Code toggle while at the bottom keeps following: a click, a tap, or a tap right after a drag', async () => {
    for (const input of ['mouse', 'tap', 'drag'] as const) {
      const page = await streamingChat(20, true)
      try {
        expect(await gap(page)).toBeLessThan(5)
        await page.evaluate((input) => {
          const toggle = document.querySelector<HTMLButtonElement>('#messages .code-toggle')!
          const touch = (type: string): Event => new Event(type, { bubbles: true })
          const events = input === 'mouse' ? [new PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse' }), new PointerEvent('pointerup', { bubbles: true, pointerType: 'mouse' })] : [touch('touchstart'), ...(input === 'drag' ? [touch('touchmove')] : []), touch('touchend')]
          for (const event of events) toggle.dispatchEvent(event)
          toggle.click()
        }, input)
        await sleep(input === 'drag' ? 1500 : 300)
        expect(Math.max(...await samples(page, gap)), input).toBeLessThan(5)
      } finally {
        await page.close()
      }
    }
  }, 30_000)

  test.skipIf(chromiumPath === undefined)('a real click on a preview\'s Code toggle in view doesn\'t pause following', async () => {
    const page = await streamingChat(0, true, 4)
    try {
      const fit = (): Promise<{ below: number; chrome: number }> => page.evaluate(() => {
        const stage = document.querySelector<HTMLElement>('.stage')!
        const toggle = document.querySelector('#messages .code-toggle')!.getBoundingClientRect()
        return { below: stage.scrollHeight - (toggle.top - stage.getBoundingClientRect().top + stage.scrollTop), chrome: innerHeight - stage.clientHeight }
      })
      for (let round = 0; round < 2; round++) {
        const { below, chrome } = await fit()
        await page.setViewportSize({ width: 1000, height: Math.round(below + 120 + chrome) })
        await sleep(300)
      }
      await page.locator('#messages .code-toggle').click()
      expect(await page.evaluate(() => document.activeElement?.classList.contains('code-toggle'))).toBe(true)
      const gaps = await page.evaluate(async (text) => {
        const stage = document.querySelector<HTMLElement>('.stage')!
        const seen: number[] = []
        const timer = setInterval(() => (window as unknown as { push(text: string): void }).push(text), 20)
        for (let index = 0; index < 8; index++) { await new Promise(resolve => setTimeout(resolve, 45)); seen.push(Math.round(stage.scrollHeight - stage.scrollTop - stage.clientHeight)) }
        clearInterval(timer)
        return seen
      }, sentence)
      expect(Math.max(...gaps)).toBeLessThan(5)
    } finally {
      await page.close()
    }
  }, 20_000)

  test.skipIf(chromiumPath === undefined)('focus moving to an earlier control in the chat, by script or by Shift+Tab, leaves the reader there', async () => {
    for (const move of ['focus()', 'Shift+Tab'] as const) {
      const page = await streamingChat(20, true)
      try {
        expect(await gap(page)).toBeLessThan(5)
        if (move === 'focus()') await page.evaluate(() => document.querySelector<HTMLButtonElement>('#messages .code-toggle')!.focus())
        else {
          await page.evaluate(() => [...document.querySelectorAll<HTMLButtonElement>('[data-turn="c-chart"][data-part="reply"] button')].filter(button => button.offsetParent !== null).at(-1)!.focus({ preventScroll: true }))
          await sleep(500)
          await page.keyboard.press('Shift+Tab')
        }
        await sleep(300)
        expect(new Set(await samples(page, top)).size, move).toBe(1)
        expect(await gap(page), move).toBeGreaterThan(400)
      } finally {
        await page.close()
      }
    }
  }, 30_000)

  test.skipIf(chromiumPath === undefined)('Tools and access opened from a settled chat stays at its top through a resize', async () => {
    const page = await finishedChat(0)
    try {
      await imageLoaded(page)
      await page.setViewportSize({ width: 1000, height: 300 })
      await sleep(300)
      expect(await gap(page)).toBeLessThanOrEqual(1)
      await page.evaluate(() => dispatchEvent(new CustomEvent('quiet:show', { detail: 'tools-access' })))
      await sleep(300)
      expect(await top(page)).toBe(0)
      expect(await gap(page)).toBeGreaterThan(100)
      await page.setViewportSize({ width: 1000, height: 340 })
      await sleep(300)
      expect(await top(page)).toBe(0)
    } finally {
      await page.close()
    }
  }, 20_000)

  test.skipIf(chromiumPath === undefined)('a short chat opened right after a click in another chat still ends at the bottom when its image grows it', async () => {
    const page = await finishedChat(0)
    try {
      await imageLoaded(page)
      await page.setViewportSize({ width: 1000, height: 800 })
      await page.locator('[data-turn="c-shot"][data-part="reply"] .md').click()
      const short = 'c-short'
      const thread = { messages: [{ role: 'user', kind: 'prompt', jobId: short, ts: 900, text: 'Look', images: ['tall.svg'] }, { role: 'assistant', kind: 'text', jobId: short, text: 'Seen.' }], versions: {}, branchPoints: [], running: false, live: null }
      await page.route(`**/api/jobs/${short}/thread*`, route => route.fulfill({ json: thread }))
      await page.route(`**/api/jobs?chat=${short}`, route => route.fulfill({ json: { jobs: [{ id: short, threadRoot: short, purpose: 'chat', engine: 'claude', cwd: '/tmp', label: short, status: 'done', startedAt: 900, endedAt: 950 }] } }))
      await page.route(`**/api/jobs/${short}/queue`, route => route.fulfill({ json: { items: [] } }))
      await page.route(`**/api/jobs/${short}/images/0`, async route => { await sleep(600); await route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="600"><rect width="100" height="600" fill="teal"/></svg>' }) })
      await page.evaluate(id => dispatchEvent(new CustomEvent('quiet:open-chat', { detail: id })), short)
      await page.waitForSelector(`[data-turn="${short}"][data-part="reply"]`)
      const before = await page.evaluate(() => { const stage = document.querySelector<HTMLElement>('.stage')!; return stage.scrollHeight - stage.clientHeight })
      expect(before).toBeLessThanOrEqual(1)
      await imageLoaded(page)
      await sleep(300)
      expect(await gap(page)).toBeLessThanOrEqual(1)
      expect(await top(page)).toBeGreaterThan(0)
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
