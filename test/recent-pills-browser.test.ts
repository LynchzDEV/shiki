import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import type { Browser, BrowserContextOptions, Page } from 'playwright'

import { recordRecentBot } from '../server/bots'
import { createApp } from '../server/index'

const chromiumPath = process.env.CHROMIUM_PATH ?? (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined)
const DESKTOP = { viewport: { width: 1440, height: 900 } }
const IPHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }
const NAMES = ['Market research', 'Biz grill bot', 'Super Dev helper', 'Pricing coach']

type Item = { name: string; top: number; shown: boolean }

describe.skipIf(chromiumPath === undefined)('recent bot pills on New chat in Chromium', () => {
  let dir: string
  let server: ReturnType<Awaited<ReturnType<typeof createApp>>['listen']>
  let base: string
  let browser: Browser

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'mc-pills-'))
    process.env.SKD_CONFIG_DIR = dir
    process.env.SKD_FAKE_ENGINES = '1'
    server = (await createApp()).listen({ hostname: '127.0.0.1', port: 0 })
    base = `http://127.0.0.1:${server.server?.port}`
    browser = await (await import('playwright')).chromium.launch({ headless: true, executablePath: chromiumPath })
    for (const name of NAMES) {
      const response = await fetch(`${base}/api/bots`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, kind: 'preset', presetId: null, description: `${name} helps`, engine: 'claude', model: null, allowedModels: [], instructions: '', starters: [], tools: { read: false, edit: false, web: false }, projects: [], roles: ['admin'], canAsk: [], limits: { maxRunMinutes: 10, answersPerDay: 100, generalAsks: 5 }, look: { kind: 'mochi', palette: 'mint' } }) })
      await recordRecentBot('admin', ((await response.json()) as { bot: { id: string } }).bot.id, dir)
    }
  })

  afterAll(async () => {
    await browser?.close()
    server?.stop()
    delete process.env.SKD_CONFIG_DIR
    delete process.env.SKD_FAKE_ENGINES
    await rm(dir, { recursive: true, force: true })
  })

  async function open(device: BrowserContextOptions): Promise<Page> {
    const page = await (await browser.newContext(device)).newPage()
    await page.goto(base, { waitUntil: 'load' })
    await page.locator('#recent-bots:not([hidden]) .recent-pill').first().waitFor({ state: 'attached' })
    await page.waitForTimeout(200)
    return page
  }

  const items = (page: Page): Promise<Item[]> => page.locator('#recent-bots > *').evaluateAll(nodes => nodes.map(node => ({ name: node.textContent ?? '', top: node.getBoundingClientRect().top, shown: !(node as HTMLElement).hidden })))
  const rows = (list: Item[]): number => new Set(list.filter(item => item.shown).map(item => item.top)).size

  test('at 390 the pills and All bots stay on one row, and the pills that would wrap are dropped', async () => {
    const page = await open(IPHONE)
    const list = await items(page)
    expect(rows(list)).toBe(1)
    expect(list.filter(item => !item.shown).length).toBeGreaterThan(0)
    expect(list.filter(item => item.shown).length).toBeGreaterThan(1)
    expect(list.at(-1)).toMatchObject({ name: 'All bots', shown: true })
    await page.context().close()
  })

  test('at 1440 every recent pill shows on one row, as before', async () => {
    const page = await open(DESKTOP)
    const list = await items(page)
    expect(list.map(item => item.name)).toEqual([...NAMES].reverse().concat('All bots'))
    expect(list.every(item => item.shown)).toBe(true)
    expect(rows(list)).toBe(1)
    await page.context().close()
  })

  test('the row refits when the width changes', async () => {
    const page = await open(DESKTOP)
    await page.setViewportSize({ width: 390, height: 844 })
    await page.waitForTimeout(200)
    const narrow = await items(page)
    expect(rows(narrow)).toBe(1)
    expect(narrow.some(item => !item.shown)).toBe(true)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.waitForTimeout(200)
    expect((await items(page)).every(item => item.shown)).toBe(true)
    await page.context().close()
  })
})
