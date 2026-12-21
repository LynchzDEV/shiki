import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import type { Browser, BrowserContextOptions, Page } from 'playwright'

import { createApp } from '../server/index'

const chromiumPath = process.env.CHROMIUM_PATH ?? (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined)
const PHONE: BrowserContextOptions = { viewport: { width: 669, height: 951 }, hasTouch: true, isMobile: true }
const DESKTOP: BrowserContextOptions = { viewport: { width: 1440, height: 900 } }

type Box = { height: number; scrolls: boolean; wraps: boolean; inline: string; collapsed: boolean }

declare global { interface Window { heightWrites: string[] } }

function watchHeightWrites(): void {
  window.heightWrites = []
  const box = document.getElementById('message')!
  const style = box.style
  const watched = new Proxy(style, {
    get: (target, key) => { const value = Reflect.get(target, key, target); return typeof value === 'function' ? value.bind(target) : value },
    set: (target, key, value) => { if (key === 'height') window.heightWrites.push(value); return Reflect.set(target, key, value, target) },
  })
  Object.defineProperty(box, 'style', { get: () => watched })
}

function measure(): Box {
  const box = document.getElementById('message') as HTMLTextAreaElement
  return {
    height: Math.round(box.getBoundingClientRect().height),
    scrolls: box.scrollHeight > box.clientHeight,
    wraps: box.scrollWidth <= box.clientWidth,
    inline: box.style.height,
    collapsed: window.heightWrites.includes(''),
  }
}

function clearAfterSend(): void {
  const box = document.getElementById('message') as HTMLTextAreaElement
  box.value = ''
  box.style.height = ''
  window.heightWrites = []
  box.dispatchEvent(new Event('input'))
}

describe.skipIf(chromiumPath === undefined)('the message box grows and shrinks with what you type', () => {
  let dir: string
  let server: ReturnType<Awaited<ReturnType<typeof createApp>>['listen']>
  let base: string
  let browser: Browser

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'mc-composer-'))
    process.env.SKD_CONFIG_DIR = dir
    server = (await createApp()).listen({ hostname: '127.0.0.1', port: 0 })
    base = `http://127.0.0.1:${server.server?.port}`
    browser = await (await import('playwright')).chromium.launch({ headless: true, executablePath: chromiumPath })
  })

  afterAll(async () => {
    await browser?.close()
    server?.stop()
    delete process.env.SKD_CONFIG_DIR
    await rm(dir, { recursive: true, force: true })
  })

  async function open(device: BrowserContextOptions, withoutFieldSizing = false): Promise<Page> {
    const page = await (await browser.newContext(device)).newPage()
    await page.goto(base, { waitUntil: 'load' })
    await page.evaluate(() => dispatchEvent(new CustomEvent('quiet:sidebar-open', { detail: false })))
    if (withoutFieldSizing) await page.addStyleTag({ content: '#message { field-sizing: fixed !important; }' })
    await page.evaluate(watchHeightWrites)
    await page.locator('#message').focus()
    return page
  }

  for (const [path, withoutFieldSizing] of [['the browser sizes it', false], ['an older browser measures it', true]] as const) {
    test(`on a phone, when ${path}, it grows per line, shrinks on delete, wraps, caps at 140px and never collapses while typing`, async () => {
      const page = await open(PHONE, withoutFieldSizing)
      const one = await page.evaluate(measure)
      await page.keyboard.type('first\nsecond\nthird')
      const three = await page.evaluate(measure)
      expect(three.height).toBeGreaterThan(one.height)
      for (let key = 0; key < 'second\nthird'.length + 1; key++) await page.keyboard.press('Backspace')
      expect((await page.evaluate(measure)).height).toBe(one.height)

      await page.keyboard.type(` ${'x'.repeat(200)}`)
      const long = await page.evaluate(measure)
      expect(long.wraps).toBe(true)
      expect(long.height).toBeGreaterThan(one.height)

      await page.keyboard.type(Array.from({ length: 12 }, (_, line) => `\nline ${line}`).join(''))
      const capped = await page.evaluate(measure)
      expect(capped.height).toBeLessThanOrEqual(140)
      expect(capped.height).toBeGreaterThanOrEqual(138)
      expect(capped.scrolls).toBe(true)
      expect(capped.collapsed).toBe(false)

      await page.evaluate(clearAfterSend)
      expect((await page.evaluate(measure)).height).toBe(one.height)
      await page.context().close()
    })
  }

  test('on desktop the box keeps today’s sizing from its scroll height, capped at 138px', async () => {
    const page = await open(DESKTOP)
    await page.keyboard.type('first')
    await page.keyboard.press('Shift+Enter')
    await page.keyboard.type('second')
    await page.keyboard.press('Shift+Enter')
    await page.keyboard.type('third')
    const box = await page.evaluate(measure)
    const scrollHeight = await page.evaluate(() => document.getElementById('message')!.scrollHeight)
    expect(box.inline).toBe(`${Math.min(138, scrollHeight)}px`)
    expect(box.collapsed).toBe(true)
    await page.context().close()
  })
})
