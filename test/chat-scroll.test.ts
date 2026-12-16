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

  async function streamingChat(deltaMs: number, preview = false, opening = 60, device: Parameters<Browser['newPage']>[0] = { viewport: { width: 1000, height: 600 } }, before: (page: Page) => Promise<void> = async () => {}): Promise<Page> {
    const page = await browser!.newPage(device)
    await before(page)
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

  const jump = (page: Page) => page.locator('#chat-jump')
  const jumpShown = (page: Page): Promise<boolean> => page.evaluate(() => !document.querySelector<HTMLElement>('#chat-jump')!.hidden)
  const pushReply = (page: Page): Promise<void> => page.evaluate(text => (window as unknown as { push(text: string): void }).push(`${text.repeat(40)}\n\n`), sentence)
  const noScrollend = (page: Page): Promise<void> => page.addInitScript(() => {
    delete (HTMLElement.prototype as { onscrollend?: unknown }).onscrollend
    addEventListener('scrollend', event => event.stopImmediatePropagation(), true)
  })
  const scrolledUp = async (before?: (page: Page) => Promise<void>): Promise<Page> => {
    const page = await streamingChat(0, false, 60, undefined, before)
    await page.mouse.wheel(0, -600)
    await sleep(400)
    return page
  }

  test.skipIf(chromiumPath === undefined)('a long chat scrolled up shows Jump to bottom, and it is hidden at the bottom', async () => {
    const page = await streamingChat(0)
    try {
      expect(await jumpShown(page)).toBe(false)
      await page.mouse.wheel(0, -600)
      await sleep(400)
      expect(await jumpShown(page)).toBe(true)
      expect(await jump(page).innerText()).toContain('Jump to bottom')
      await page.mouse.wheel(0, 100_000)
      await sleep(400)
      expect(await jumpShown(page)).toBe(false)
    } finally {
      await page.close()
    }
  }, 20_000)

  test.skipIf(chromiumPath === undefined)('clicking Jump to bottom reaches the bottom, hides it, and follows the next streamed reply', async () => {
    const page = await scrolledUp()
    try {
      await jump(page).click()
      await sleep(900)
      expect(await gap(page)).toBeLessThan(5)
      expect(await jumpShown(page)).toBe(false)
      await pushReply(page)
      await sleep(600)
      expect(await gap(page)).toBeLessThan(5)
      expect(await jumpShown(page)).toBe(false)
    } finally {
      await page.close()
    }
  }, 20_000)

  test.skipIf(chromiumPath === undefined)('Ctrl+End from the page jumps to the bottom and keeps following', async () => {
    const page = await scrolledUp()
    try {
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
      await page.keyboard.press('Control+End')
      await sleep(900)
      expect(await gap(page)).toBeLessThan(5)
      expect(await jumpShown(page)).toBe(false)
      await pushReply(page)
      await sleep(600)
      expect(await gap(page)).toBeLessThan(5)
    } finally {
      await page.close()
    }
  }, 20_000)

  test.skipIf(chromiumPath === undefined)('Ctrl+End with the caret mid-text in the composer keeps the text and still reaches the bottom', async () => {
    const page = await scrolledUp()
    try {
      await page.focus('#message')
      await page.keyboard.type('hello world')
      for (let step = 0; step < 5; step++) await page.keyboard.press('ArrowLeft')
      await page.keyboard.press('Control+End')
      await sleep(900)
      expect(await page.inputValue('#message')).toBe('hello world')
      expect(await page.evaluate(() => (document.querySelector('#message') as HTMLTextAreaElement).selectionStart)).toBe('hello world'.length)
      expect(await gap(page)).toBeLessThan(5)
    } finally {
      await page.close()
    }
  }, 20_000)

  test.skipIf(chromiumPath === undefined)('at phone size the shortcut hint is not visible', async () => {
    const page = await streamingChat(0, false, 60, { viewport: { width: 390, height: 700 }, hasTouch: true, isMobile: true })
    try {
      await page.evaluate(() => { document.querySelector('.stage')!.scrollTop = 0 })
      await sleep(400)
      expect(await jumpShown(page)).toBe(true)
      expect(await page.locator('#chat-jump kbd').isVisible()).toBe(false)
      expect(await jump(page).innerText()).toBe('Jump to bottom ↓')
    } finally {
      await page.close()
    }
  }, 20_000)

  test.skipIf(chromiumPath === undefined)('Jump to bottom clicked inside the reader timeout follows a reply that streams in during its short glide', async () => {
    const page = await streamingChat(0)
    try {
      await page.route(`**/api/jobs/${CHAT}/thread*`, () => {})
      await sleep(800)
      await page.mouse.wheel(0, -200)
      await page.evaluate((text) => {
        const button = document.querySelector<HTMLElement>('#chat-jump')!
        const stage = document.querySelector('.stage')!
        button.addEventListener('pointerdown', () => stage.dispatchEvent(new WheelEvent('wheel', { deltaY: -30 })), { once: true })
        button.addEventListener('click', () => stage.addEventListener('scroll', () => (window as unknown as { push(text: string): void }).push(text), { once: true }), { once: true })
      }, `${sentence.repeat(20)}\n\n`)
      await jump(page).click()
      await sleep(900)
      expect(await gap(page)).toBeLessThan(5)
    } finally {
      await page.close()
    }
  }, 20_000)

  test.skipIf(chromiumPath === undefined)('Jump to bottom stays hidden on every frame of its own glide, even without scrollend', async () => {
    const page = await scrolledUp(noScrollend)
    try {
      await page.evaluate(() => {
        const button = document.querySelector<HTMLElement>('#chat-jump')!
        const stage = document.querySelector('.stage')!
        const seen: boolean[] = []
        Object.assign(window, { seen })
        button.addEventListener('click', () => {
          const until = performance.now() + 1500
          let ended = false
          stage.addEventListener('scrollend', () => { ended = true }, { once: true })
          const sample = (): void => { seen.push(!button.hidden); if (!ended && performance.now() < until) requestAnimationFrame(sample) }
          requestAnimationFrame(sample)
        }, { once: true })
      })
      await jump(page).click()
      await sleep(1600)
      const seen = await page.evaluate(() => (window as unknown as { seen: boolean[] }).seen)
      expect(seen.length).toBeGreaterThan(5)
      expect(seen.filter(Boolean)).toEqual([])
      expect(await gap(page)).toBeLessThan(5)
    } finally {
      await page.close()
    }
  }, 20_000)

  test.skipIf(chromiumPath === undefined)('a chat still opening never shows Jump to bottom, even behind a long Not sent card the reader wheels up through', async () => {
    const page = await streamingChat(0)
    try {
      let failReply = (): void => {}
      await page.route(`**/api/jobs/${CHAT}/reply`, async route => { await new Promise<void>(resolve => { failReply = resolve }); await route.fulfill({ status: 500, json: { error: 'The server is busy' } }) })
      await page.fill('#message', sentence.repeat(30))
      await page.keyboard.press('Enter')
      await page.keyboard.type('newer')
      failReply()
      await page.waitForSelector('#messages .not-sent')
      await page.evaluate(id => dispatchEvent(new CustomEvent('quiet:open-chat', { detail: id })), OTHER)
      await page.waitForFunction(() => (window as unknown as { sources: unknown[] }).sources.length > 1)
      await page.route(`**/api/jobs/${CHAT}/thread*`, async route => { await sleep(400); await route.fulfill({ json: threadOf(CHAT, false) }) })
      const opening = await page.evaluate(async (id) => {
        const button = document.querySelector<HTMLElement>('#chat-jump')!
        const stage = document.querySelector('.stage')!
        const seen: boolean[] = []
        let farthest = 0
        dispatchEvent(new CustomEvent('quiet:open-chat', { detail: id }))
        while (document.querySelector(`#messages > [data-turn="${id}"]`) === null) {
          stage.dispatchEvent(new WheelEvent('wheel', { deltaY: -30 }))
          stage.scrollBy(0, -30)
          seen.push(!button.hidden)
          farthest = Math.max(farthest, stage.scrollHeight - stage.scrollTop - stage.clientHeight)
          await new Promise(resolve => requestAnimationFrame(resolve))
        }
        return { seen, farthest, card: document.querySelector('#messages .not-sent') !== null }
      }, CHAT)
      expect(opening.card).toBe(true)
      expect(opening.farthest).toBeGreaterThan(80)
      expect(opening.seen.length).toBeGreaterThan(10)
      expect(opening.seen.filter(Boolean)).toEqual([])
    } finally {
      await page.close()
    }
  }, 20_000)

  test.skipIf(chromiumPath === undefined)('on a Mac, Cmd+Down with the mention menu open jumps the chat and leaves the menu selection alone', async () => {
    const mac = async (page: Page): Promise<void> => {
      await page.addInitScript(() => {
        Object.defineProperty(Navigator.prototype, 'platform', { get: () => 'MacIntel' })
        Object.defineProperty(Navigator.prototype, 'userAgentData', { get: () => ({ platform: 'macOS' }) })
      })
      await page.route('**/api/chat/files*', route => route.fulfill({ json: { files: [{ path: 'a.ts' }, { path: 'b.ts' }, { path: 'c.ts' }], project: 'demo' } }))
    }
    const page = await streamingChat(0, false, 60, undefined, mac)
    try {
      await page.mouse.wheel(0, -600)
      await sleep(400)
      await page.focus('#message')
      await page.keyboard.type('@')
      await page.waitForFunction(() => document.querySelectorAll('.mention-menu button.row').length === 3)
      const current = (): Promise<number> => page.evaluate(() => [...document.querySelectorAll('.mention-menu button.row')].findIndex(row => row.classList.contains('current')))
      expect(await current()).toBe(0)
      await page.keyboard.press('Meta+ArrowDown')
      await sleep(900)
      expect(await current()).toBe(0)
      expect(await gap(page)).toBeLessThan(5)
      expect(await jump(page).getAttribute('aria-keyshortcuts')).toBe('Meta+ArrowDown')
      expect(await page.locator('#chat-jump kbd').innerText()).toBe('(⌘↓)')
    } finally {
      await page.close()
    }
  }, 20_000)

  test.skipIf(chromiumPath === undefined)('Jump to bottom sits 12px above the message box on desktop and phone, and 12px above the session strip when it shows', async () => {
    const strip = (page: Page): Promise<void> => page.route('**/api/outcomes*', route => route.fulfill({ json: { totals: { passed: 1, failed: 0 }, items: [], last: 0 } }))
    const cases = [
      { name: 'desktop', device: { viewport: { width: 1100, height: 600 } }, before: async () => {}, below: '#composer' },
      { name: 'phone', device: { viewport: { width: 390, height: 700 }, hasTouch: true, isMobile: true }, before: async () => {}, below: '#composer' },
      { name: 'desktop with the session strip', device: { viewport: { width: 1100, height: 600 } }, before: strip, below: '.oc-line' },
    ]
    for (const { name, device, before, below } of cases) {
      const page = await streamingChat(0, false, 60, device, before)
      try {
        await page.evaluate(() => { document.querySelector('.stage')!.scrollTop = 0 })
        await sleep(600)
        expect(await jumpShown(page), name).toBe(true)
        const space = await page.evaluate(selector => document.querySelector(selector)!.getBoundingClientRect().top - document.querySelector('#chat-jump')!.getBoundingClientRect().bottom, below)
        expect(Math.abs(space - 12), `${name}: ${space}px`).toBeLessThanOrEqual(1)
      } finally {
        await page.close()
      }
    }
  }, 30_000)

  test.skipIf(chromiumPath === undefined)('the empty start screen never shows Jump to bottom', async () => {
    const page = await browser!.newPage({ viewport: { width: 1000, height: 600 } })
    try {
      await page.goto(`${base}/`)
      await page.waitForSelector('#welcome')
      await sleep(300)
      expect(await jumpShown(page)).toBe(false)
    } finally {
      await page.close()
    }
  }, 20_000)

  test.skipIf(chromiumPath === undefined)('Ctrl+End in the open account menu moves its focus as it does with no chat open and leaves the chat where it is', async () => {
    const endInAccountMenu = async (page: Page): Promise<{ first: string; after: string }> => {
      await page.locator('#open-account, [data-account]').locator('visible=true').first().click()
      const focused = (): Promise<string> => page.evaluate(() => document.activeElement?.closest('.acct-menu') ? document.activeElement.textContent!.trim() : '')
      const first = await focused()
      await page.keyboard.press('Control+End')
      return { first, after: await focused() }
    }
    const plain = await browser!.newPage({ viewport: { width: 1000, height: 600 } })
    let noChat = { first: '', after: '' }
    try {
      await plain.goto(`${base}/`)
      await plain.waitForSelector('#welcome')
      noChat = await endInAccountMenu(plain)
    } finally {
      await plain.close()
    }
    expect(noChat.first).not.toBe('')
    expect(noChat.after).not.toBe(noChat.first)
    const page = await scrolledUp()
    try {
      const before = await gap(page)
      expect(await endInAccountMenu(page)).toEqual(noChat)
      await sleep(900)
      expect(Math.abs(await gap(page) - before)).toBeLessThan(5)
    } finally {
      await page.close()
    }
  }, 20_000)

  test.skipIf(chromiumPath === undefined)('Ctrl+End with focus on the sidebar Bots link leaves the chat where it is', async () => {
    const page = await scrolledUp()
    try {
      const before = await gap(page)
      await page.focus('#open-bots')
      expect(await page.evaluate(() => document.activeElement?.id)).toBe('open-bots')
      await page.keyboard.press('Control+End')
      await sleep(900)
      expect(Math.abs(await gap(page) - before)).toBeLessThan(5)
    } finally {
      await page.close()
    }
  }, 20_000)

  test.skipIf(chromiumPath === undefined)('a long turn coming in at the bottom glides after it without ever showing Jump to bottom', async () => {
    const page = await streamingChat(0)
    try {
      expect(await gap(page)).toBeLessThan(5)
      const next = 'c-next'
      const finished = (id: string, at: number) => ({ id, threadRoot: CHAT, purpose: 'chat', engine: 'claude', cwd: '/tmp', label: id, status: 'done', startedAt: at, endedAt: at + 50 })
      await page.route(`**/api/jobs/${CHAT}/thread*`, route => route.fulfill({ json: {
        messages: [
          { role: 'user', kind: 'prompt', jobId: CHAT, ts: 1000, text: 'Write a long story' },
          { role: 'assistant', kind: 'text', jobId: CHAT, text: `${sentence.repeat(60)}\n\n` },
          { role: 'user', kind: 'prompt', jobId: next, ts: 2000, text: 'Keep going' },
          { role: 'assistant', kind: 'text', jobId: next, text: `${sentence.repeat(200)}\n\n` },
        ],
        versions: {}, branchPoints: [], running: false,
      } }))
      await page.route(`**/api/jobs?chat=${CHAT}`, route => route.fulfill({ json: { jobs: [finished(CHAT, 1000), finished(next, 2000)] } }))
      const glide = await page.evaluate(async () => {
        const button = document.querySelector<HTMLElement>('#chat-jump')!
        const stage = document.querySelector('.stage')!
        const seen: boolean[] = []
        let farthest = 0
        ;(window as unknown as { sources: Array<{ onmessage(event: { data: string }): void }> }).sources.at(-1)!.onmessage({ data: JSON.stringify({ type: 'result' }) })
        const until = performance.now() + 2000
        while (performance.now() < until) {
          seen.push(!button.hidden)
          farthest = Math.max(farthest, stage.scrollHeight - stage.scrollTop - stage.clientHeight)
          await new Promise(resolve => requestAnimationFrame(resolve))
        }
        return { seen, farthest }
      })
      expect(glide.farthest).toBeGreaterThan(80)
      expect(glide.seen.length).toBeGreaterThan(10)
      expect(glide.seen.filter(Boolean)).toEqual([])
      expect(await gap(page)).toBeLessThan(5)
    } finally {
      await page.close()
    }
  }, 20_000)

  test.skipIf(chromiumPath === undefined)('a click inside the last reply at the bottom, then the reply growing 600px without a new turn, shows Jump to bottom', async () => {
    const page = await streamingChat(0)
    try {
      await page.route(`**/api/jobs/${CHAT}/thread*`, () => {})
      expect(await gap(page)).toBeLessThan(5)
      const point = await page.evaluate(() => {
        const reply = [...document.querySelectorAll<HTMLElement>('#messages > [data-part="reply"]')].at(-1)!
        const box = reply.getBoundingClientRect()
        const y = Math.min(box.bottom, document.querySelector('.stage')!.getBoundingClientRect().bottom) - 20
        return { x: box.left + box.width / 2, y, inside: reply.contains(document.elementFromPoint(box.left + box.width / 2, y)) }
      })
      expect(point.inside).toBe(true)
      await page.mouse.click(point.x, point.y)
      await page.evaluate(() => {
        const body = [...document.querySelectorAll('#messages > [data-part="reply"] .msg-body')].at(-1)!
        body.append(Object.assign(document.createElement('div'), { style: 'height: 600px' }))
      })
      await sleep(400)
      expect(await gap(page)).toBeGreaterThan(200)
      expect(await jumpShown(page)).toBe(true)
    } finally {
      await page.close()
    }
  }, 20_000)

  test.skipIf(chromiumPath === undefined)('without scrollend, a touch tap that stops Jump to bottom mid-glide shows it again', async () => {
    const page = await streamingChat(0, false, 60, { viewport: { width: 1000, height: 600 }, hasTouch: true }, noScrollend)
    try {
      await page.mouse.wheel(0, -600)
      await sleep(400)
      expect(await jumpShown(page)).toBe(true)
      await page.evaluate(() => {
        const stage = document.querySelector<HTMLElement>('.stage')!
        stage.addEventListener('touchstart', () => stage.scrollTo({ top: stage.scrollTop, behavior: 'instant' }), { once: true })
      })
      await jump(page).click()
      await page.touchscreen.tap(500, 200)
      await sleep(300)
      expect(await gap(page)).toBeGreaterThan(80)
      expect(await jumpShown(page)).toBe(true)
    } finally {
      await page.close()
    }
  }, 20_000)

  test.skipIf(chromiumPath === undefined)('without scrollend, Jump to bottom shows again within 1100ms when its glide stops more than 80px from the bottom', async () => {
    const page = await scrolledUp(noScrollend)
    try {
      expect(await jumpShown(page)).toBe(true)
      const after = await page.evaluate(async () => {
        const button = document.querySelector<HTMLElement>('#chat-jump')!
        const stage = document.querySelector('.stage')!
        stage.addEventListener('scroll', () => [...document.querySelectorAll('#messages > [data-part="reply"] .msg-body')].at(-1)!.append(Object.assign(document.createElement('div'), { style: 'height: 600px' })), { once: true })
        button.click()
        const clicked = performance.now()
        while (button.hidden && performance.now() - clicked < 1500) await new Promise(resolve => requestAnimationFrame(resolve))
        return { ms: Math.round(performance.now() - clicked), gap: Math.round(stage.scrollHeight - stage.scrollTop - stage.clientHeight) }
      })
      expect(after.gap).toBeGreaterThan(80)
      expect(after.ms).toBeLessThan(1100)
    } finally {
      await page.close()
    }
  }, 20_000)

  test.skipIf(chromiumPath === undefined)('without scrollend, a wheel that interrupts Jump to bottom without moving the chat shows it again within 400ms', async () => {
    const page = await scrolledUp(noScrollend)
    try {
      await page.route(`**/api/jobs/${CHAT}/thread*`, () => {})
      expect(await jumpShown(page)).toBe(true)
      const after = await page.evaluate(async () => {
        const button = document.querySelector<HTMLElement>('#chat-jump')!
        const stage = document.querySelector<HTMLElement>('.stage')!
        const frame = (): Promise<unknown> => new Promise(resolve => requestAnimationFrame(resolve))
        let lastScroll = performance.now()
        stage.addEventListener('scroll', () => { lastScroll = performance.now() })
        button.click()
        await frame()
        await frame()
        stage.scrollTo({ top: stage.scrollTop, behavior: 'instant' })
        while (performance.now() - lastScroll < 100) await frame()
        const hiddenBeforeWheel = button.hidden
        const top = stage.scrollTop
        stage.dispatchEvent(new WheelEvent('wheel', { deltaY: -30 }))
        const wheeled = performance.now()
        while (button.hidden && performance.now() - wheeled < 400) await frame()
        return { hiddenBeforeWheel, moved: stage.scrollTop !== top, shown: !button.hidden, gap: Math.round(stage.scrollHeight - stage.scrollTop - stage.clientHeight) }
      })
      expect(after.hiddenBeforeWheel).toBe(true)
      expect(after.moved).toBe(false)
      expect(after.gap).toBeGreaterThan(80)
      expect(after.shown).toBe(true)
    } finally {
      await page.close()
    }
  }, 20_000)

  describe('a long chat draws older turns as the reader scrolls up (real Chromium)', () => {
    const LONG = 'm1'
    const STEP = 600
    const reply = [sentence.repeat(2), sentence.repeat(2), sentence.repeat(2)].join('\n\n')
    const numbers = Array.from({ length: 60 }, (_, index) => index + 1)
    const thread = { messages: numbers.flatMap(n => [{ role: 'user', kind: 'prompt', jobId: `m${n}`, ts: 1000 + n, text: `Question ${n}` }, { role: 'assistant', kind: 'text', jobId: `m${n}`, text: reply }]), versions: {}, branchPoints: [], running: false, live: null }
    const jobs = { jobs: numbers.map(n => ({ id: `m${n}`, threadRoot: LONG, purpose: 'chat', engine: 'claude', cwd: '/tmp', label: `m${n}`, status: 'done', startedAt: 1000 + n, endedAt: 1050 + n })) }
    const prompts = (page: Page): Promise<number> => page.evaluate(() => document.querySelectorAll('#messages [data-part="prompt"]').length)
    const firstPrompt = (page: Page): Promise<string> => page.evaluate(() => document.querySelector<HTMLElement>('#messages [data-part="prompt"]')!.dataset.turn!)
    const rowTop = (page: Page, turn: string): Promise<number> => page.evaluate(id => document.querySelector(`#messages [data-turn="${id}"][data-part="prompt"]`)!.getBoundingClientRect().top, turn)
    const openLong = async (): Promise<Page> => {
      const page = await browser!.newPage({ viewport: { width: 1000, height: 600 } })
      await page.route(`**/api/jobs/${LONG}/thread*`, route => route.fulfill({ json: thread }))
      await page.route(`**/api/jobs?chat=${LONG}`, route => route.fulfill({ json: jobs }))
      await page.route(`**/api/jobs/${LONG}/queue`, route => route.fulfill({ json: { items: [] } }))
      await page.goto(`${base}/?chat=${LONG}`)
      await page.waitForFunction(() => document.querySelectorAll('#messages [data-part="prompt"]').length === 20)
      await sleep(400)
      return page
    }

    test.skipIf(chromiumPath === undefined)('scrolling to the top draws earlier turns without moving what the reader sees', async () => {
      const page = await openLong()
      try {
        const tracked = await firstPrompt(page)
        expect(tracked).toBe('m41')
        await page.mouse.move(500, 300)
        let before = 0
        let shownBefore = false
        for (let step = 0; step < 40 && await prompts(page) === 20; step++) {
          before = await rowTop(page, tracked)
          shownBefore = await jumpShown(page)
          await page.mouse.wheel(0, -STEP)
          await sleep(400)
        }
        expect(await prompts(page)).toBeGreaterThan(20)
        expect(shownBefore).toBe(true)
        expect(Math.abs(await rowTop(page, tracked) - (before + STEP))).toBeLessThanOrEqual(2)
        expect(await jumpShown(page)).toBe(true)
        for (let flick = 0; flick < 10 && await page.locator('#messages [data-turn="m1"][data-part="prompt"]').count() === 0; flick++) {
          const first = await firstPrompt(page)
          const was = { top: await rowTop(page, first), scrolled: await top(page) }
          await page.mouse.wheel(0, -100_000)
          await sleep(600)
          expect(Math.abs(await rowTop(page, first) - (was.top + was.scrolled))).toBeLessThanOrEqual(2)
        }
        expect(await page.locator('#messages [data-turn="m1"][data-part="prompt"]').innerText()).toContain('Question 1')
        expect(await prompts(page)).toBe(60)
        expect(await page.locator('#messages .chat-earlier').count()).toBe(0)
      } finally {
        await page.close()
      }
    }, 40_000)

    test.skipIf(chromiumPath === undefined)('a long chat moved near the top by something other than the reader stays there while earlier turns draw', async () => {
      const page = await openLong()
      try {
        const tracked = await firstPrompt(page)
        await page.evaluate(id => document.querySelector(`#messages [data-turn="${id}"][data-part="prompt"]`)!.scrollIntoView(), tracked)
        await page.waitForFunction(() => document.querySelectorAll('#messages [data-part="prompt"]').length > 20)
        const drawn = await rowTop(page, tracked)
        await sleep(1500)
        expect(await gap(page)).toBeGreaterThan(1000)
        expect(Math.abs(await rowTop(page, tracked) - drawn)).toBeLessThanOrEqual(2)
      } finally {
        await page.close()
      }
    }, 20_000)
  })

  test('a message read mid-reply sits between what the bot did before and after it, and the live text grows only the part after', async () => {
    if (browser === null) return
    const page = await browser.newPage({ viewport: { width: 1000, height: 700 } })
    await page.addInitScript(() => {
      const sources: Array<{ onmessage: ((event: { data: string }) => void) | null }> = []
      Object.assign(window, {
        sources,
        EventSource: class { onmessage = null; onerror = null; constructor() { sources.push(this) } close(): void {} },
        push: (text: string) => sources.at(-1)?.onmessage?.({ data: JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } }) }),
      })
    })
    const id = 'c-slip-live'
    const messages = [
      { role: 'user', kind: 'prompt', jobId: id, ts: 1000, text: 'ok go with the test number' },
      { role: 'assistant', kind: 'tool', jobId: id, title: 'Bash', detail: 'Place the call', input: '{}', result: 'queued', resultIsError: false },
      { role: 'assistant', kind: 'text', jobId: id, text: 'Placing the call now.' },
      { role: 'user', kind: 'slipped', jobId: id, text: 'its call, but silence call' },
    ]
    await page.route(`**/api/jobs/${id}/thread*`, route => route.fulfill({ json: { messages, versions: {}, branchPoints: [], running: true, live: { jobId: id, offset: 0, partial: false } } }))
    await page.route(`**/api/jobs?chat=${id}`, route => route.fulfill({ json: { jobs: [{ id, threadRoot: id, purpose: 'chat', engine: 'claude', cwd: '/tmp', label: 'call', status: 'running', startedAt: 1000, endedAt: null }] } }))
    await page.route(`**/api/jobs/${id}/queue`, route => route.fulfill({ json: { items: [] } }))
    await page.goto(`${base}/?chat=${id}`)
    await page.waitForFunction(() => (window as unknown as { sources: unknown[] }).sources.length > 0)
    await page.evaluate(() => (window as unknown as { push(text: string): void }).push('Silent means the audio never reached you.'))
    await page.waitForFunction(() => document.querySelector('[data-part="reply"] .md')?.textContent?.includes('Silent means'))
    const rows = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('#messages > [data-turn]')].map(row => `${row.dataset.part}: ${(row.querySelector('.user-message, .md')?.textContent ?? '').trim()}`))
    expect(rows).toEqual(['prompt: ok go with the test number', 'reply-0: Placing the call now.', 'slipped-0: its call, but silence call', 'reply: Silent means the audio never reached you.'])
    if (process.env.SKD_SHOT !== undefined) await page.screenshot({ path: process.env.SKD_SHOT })
    await page.close()
  }, 20_000)
})
