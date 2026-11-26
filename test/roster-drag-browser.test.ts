import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import type { Browser, BrowserContextOptions, Page } from 'playwright'

import { createApp } from '../server/index'

const chromiumPath = process.env.CHROMIUM_PATH ?? (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined)
const DESKTOP = { viewport: { width: 1440, height: 900 } }
const IPHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }

describe.skipIf(chromiumPath === undefined)('dragging bot rows in Chromium', () => {
  let dir: string
  let server: ReturnType<Awaited<ReturnType<typeof createApp>>['listen']>
  let base: string
  let browser: Browser
  const ids: string[] = []

  const call = async (method: string, path: string, body?: unknown): Promise<Record<string, unknown>> => {
    const response = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
    return await response.json() as Record<string, unknown>
  }
  const pinned = async (): Promise<unknown> => (await call('GET', '/api/roster')).pinned

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'mc-drag-'))
    process.env.SKD_CONFIG_DIR = dir
    server = (await createApp()).listen({ hostname: '127.0.0.1', port: 0 })
    base = `http://127.0.0.1:${server.server?.port}`
    browser = await (await import('playwright')).chromium.launch({ headless: true, executablePath: chromiumPath })
    for (const name of ['Alpha bot', 'Beta bot']) {
      const created = await call('POST', '/api/bots', { name, kind: 'preset', presetId: null, description: `${name} helps`, engine: 'claude', model: null, allowedModels: [], instructions: '', starters: [], tools: { read: false, edit: false, web: false }, projects: [], roles: ['admin'], canAsk: [], limits: { maxRunMinutes: 10, answersPerDay: 100, generalAsks: 5 }, look: { kind: 'mochi', palette: 'mint' } })
      ids.push((created.bot as { id: string }).id)
    }
  })

  beforeEach(async () => { await call('PUT', '/api/roster', { pinned: ids }) })

  afterAll(async () => {
    await browser?.close()
    server?.stop()
    delete process.env.SKD_CONFIG_DIR
    await rm(dir, { recursive: true, force: true })
  })

  async function open(device: BrowserContextOptions): Promise<Page> {
    const page = await (await browser.newContext(device)).newPage()
    await page.goto(base, { waitUntil: 'load' })
    await page.locator('.sb-bots .sb-row').nth(1).waitFor()
    return page
  }

  async function drag(page: Page, name: string, dx: number, dy: number): Promise<void> {
    const box = (await page.locator('.sb-bots .sb-row', { hasText: name }).boundingBox())!
    const x = box.x + 80, y = box.y + box.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + dx, y + dy, { steps: 12 })
    await page.waitForTimeout(300)
    await page.mouse.up()
    await page.waitForTimeout(700)
  }

  const historyOpens = async (page: Page, tap = false): Promise<boolean> => {
    await (tap ? page.locator('#search').tap() : page.locator('#search').click())
    return await page.locator('#history').waitFor({ state: 'visible', timeout: 2000 }).then(() => true, () => false)
  }

  test('after a drag that leaves the row in place, the next click still works', async () => {
    const page = await open(DESKTOP)
    await drag(page, 'Alpha bot', 0, 8)
    expect(await historyOpens(page)).toBe(true)
    expect(await pinned()).toEqual(ids)
    await page.context().close()
  }, 60000)

  test('after a row is dragged off the list and let go, the next click still works', async () => {
    const page = await open(DESKTOP)
    await drag(page, 'Alpha bot', 300, 0)
    expect(await historyOpens(page)).toBe(true)
    expect(await pinned()).toEqual(ids)
    await page.context().close()
  }, 60000)

  test('a real reorder saves, and the next click still works', async () => {
    const page = await open(DESKTOP)
    const beta = (await page.locator('.sb-bots .sb-row', { hasText: 'Beta bot' }).boundingBox())!
    await drag(page, 'Alpha bot', 0, beta.height - 6)
    expect(await pinned()).toEqual([ids[1], ids[0]])
    expect(await historyOpens(page)).toBe(true)
    await page.context().close()
  }, 60000)

  test('on a phone, a long press let go without moving opens the menu, and the next tap still works', async () => {
    const page = await open(IPHONE)
    const box = (await page.locator('.sb-bots .sb-row', { hasText: 'Alpha bot' }).boundingBox())!
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + 120, y: box.y + box.height / 2 }] })
    await page.waitForTimeout(650)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await page.waitForTimeout(700)
    expect(await page.locator('.row-menu [role="menuitem"]').allTextContents()).toEqual(['Unpin', 'Move down'])
    expect(await historyOpens(page, true)).toBe(true)
    await page.context().close()
  }, 60000)
})
