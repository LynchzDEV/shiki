import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import type { Browser, BrowserContextOptions, Locator, Page } from 'playwright'

import { createApp } from '../server/index'

const chromiumPath = process.env.CHROMIUM_PATH ?? (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined)
const DESKTOP = { viewport: { width: 1440, height: 900 } }
const IPHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }

const SEEDED = [['seed-one', 'Term one', 3], ['seed-two', 'Term two', 2], ['seed-three', 'Term three', 1]] as const

describe.skipIf(chromiumPath === undefined)('dragging bot and terminal rows in Chromium', () => {
  let dir: string
  let home: string
  let server: ReturnType<Awaited<ReturnType<typeof createApp>>['listen']>
  let base: string
  let browser: Browser
  const ids: string[] = []

  const call = async (method: string, path: string, body?: unknown): Promise<Record<string, unknown>> => {
    const response = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
    return await response.json() as Record<string, unknown>
  }
  const pinned = async (): Promise<unknown> => (await call('GET', '/api/roster')).pinned
  const pinnedTerminals = async (): Promise<unknown> => (await call('GET', '/api/roster')).terminals

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'mc-drag-'))
    home = await mkdtemp(join(homedir(), 'mc-drag-home-'))
    process.env.SKD_CONFIG_DIR = dir
    process.env.SKD_FAKE_ENGINES = '1'
    const endedAt = (hours: number): number => Date.now() + hours * 3_600_000
    await writeFile(join(dir, 'terminals.jsonl'), SEEDED.map(([id, title, hours]) => JSON.stringify({ id, engine: 'codex', cwd: home, title, sessionId: null, createdAt: endedAt(hours) - 60_000, endedAt: endedAt(hours) })).join('\n') + '\n')
    server = (await createApp()).listen({ hostname: '127.0.0.1', port: 0 })
    base = `http://127.0.0.1:${server.server?.port}`
    browser = await (await import('playwright')).chromium.launch({ headless: true, executablePath: chromiumPath })
    for (const name of ['Alpha bot', 'Beta bot']) {
      const created = await call('POST', '/api/bots', { name, kind: 'preset', presetId: null, description: `${name} helps`, engine: 'claude', model: null, allowedModels: [], instructions: '', starters: [], tools: { read: false, edit: false, web: false }, projects: [], roles: ['admin'], canAsk: [], limits: { maxRunMinutes: 10, answersPerDay: 100, generalAsks: 5 }, look: { kind: 'mochi', palette: 'mint' } })
      ids.push((created.bot as { id: string }).id)
    }
  })

  beforeEach(async () => { await call('PUT', '/api/roster', { pinned: ids, terminals: ['terminal:seed-one', 'terminal:seed-two'] }) })

  afterAll(async () => {
    await browser?.close()
    server?.stop()
    delete process.env.SKD_CONFIG_DIR
    delete process.env.SKD_FAKE_ENGINES
    await rm(dir, { recursive: true, force: true })
    await rm(home, { recursive: true, force: true })
  })

  async function open(device: BrowserContextOptions): Promise<Page> {
    const page = await (await browser.newContext(device)).newPage()
    await page.goto(base, { waitUntil: 'load' })
    if (await page.locator('#phone-sessions').isVisible()) await page.click('#phone-sessions')
    await page.locator('.sb-bots .sb-row').nth(1).waitFor()
    return page
  }

  const rowOf = (page: Page, name: string, list = '.sb-bots'): Locator => page.locator(`${list} .sb-row`, { hasText: name })
  const termKeys = async (page: Page, own: readonly string[] = []): Promise<string[]> => (await page.locator('.sb-terms .sb-row').evaluateAll(rows => rows.map(row => (row as HTMLElement).dataset.key!))).filter(key => key.startsWith('terminal:seed-') || own.includes(key))
  const rosterPuts = (page: Page): string[] => {
    const puts: string[] = []
    page.on('request', request => { if (request.method() === 'PUT' && request.url().endsWith('/api/roster')) puts.push(request.postData() ?? '') })
    return puts
  }

  async function openTerminal(id: string, title: string): Promise<{ page: Page; puts: string[] }> {
    const page = await (await browser.newContext(DESKTOP)).newPage()
    const puts = rosterPuts(page)
    await page.goto(`${base}/?terminal=${id}#terminal`, { waitUntil: 'load' })
    await page.locator('#live-stage .pane-title', { hasText: title }).waitFor({ state: 'attached' })
    await rowOf(page, 'Term one', '.sb-terms').waitFor()
    return { page, puts }
  }

  async function drag(page: Page, name: string, dx: number, dy: number, list = '.sb-bots', steps = 12): Promise<void> {
    const box = (await rowOf(page, name, list).boundingBox())!
    const x = box.x + 80, y = box.y + box.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + dx, y + dy, { steps })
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

  test('dropping a terminal in the pinned area pins it at that spot', async () => {
    const page = await open(DESKTOP)
    const two = (await rowOf(page, 'Term two', '.sb-terms').boundingBox())!
    await drag(page, 'Term three', 0, -(two.height - 6), '.sb-terms')
    expect(await pinnedTerminals()).toEqual(['terminal:seed-one', 'terminal:seed-three', 'terminal:seed-two'])
    expect(await termKeys(page)).toEqual(['terminal:seed-one', 'terminal:seed-three', 'terminal:seed-two'])
    expect(await rowOf(page, 'Term three', '.sb-terms').locator('.sb-pin').count()).toBe(1)
    expect(await pinned()).toEqual(ids)
    expect(await historyOpens(page)).toBe(true)
    await page.context().close()
  }, 60000)

  test('dragging a pinned terminal below the group unpins it', async () => {
    const page = await open(DESKTOP)
    const two = (await rowOf(page, 'Term two', '.sb-terms').boundingBox())!
    await drag(page, 'Term one', 0, 2 * two.height - 6, '.sb-terms')
    expect(await pinnedTerminals()).toEqual(['terminal:seed-two'])
    expect(await rowOf(page, 'Term one', '.sb-terms').locator('.sb-pin').count()).toBe(0)
    expect(await pinned()).toEqual(ids)
    await page.context().close()
  }, 60000)

  test('a terminal row cannot be dropped into the Bots section', async () => {
    const page = await open(DESKTOP)
    const puts = rosterPuts(page)
    const three = (await rowOf(page, 'Term three', '.sb-terms').boundingBox())!
    const alpha = (await rowOf(page, 'Alpha bot').boundingBox())!
    const bots = await page.locator('.sb-bots .sb-row').evaluateAll(rows => rows.map(row => (row as HTMLElement).dataset.key))
    await drag(page, 'Term three', 0, alpha.y + alpha.height / 2 - (three.y + three.height / 2), '.sb-terms', 40)
    expect(await page.locator('.sb-bots .sb-row').evaluateAll(rows => rows.map(row => (row as HTMLElement).dataset.key))).toEqual(bots)
    expect(await pinned()).toEqual(ids)
    expect(await rowOf(page, 'Term three', '.sb-terms').count()).toBe(1)
    expect(await termKeys(page)).toEqual(['terminal:seed-three', 'terminal:seed-one', 'terminal:seed-two'])
    expect(await pinnedTerminals()).toEqual(['terminal:seed-three', 'terminal:seed-one', 'terminal:seed-two'])
    expect(puts).toEqual([JSON.stringify({ terminals: ['terminal:seed-three', 'terminal:seed-one', 'terminal:seed-two'] })])
    await page.context().close()
  }, 60000)

  test('dragging a live terminal row onto the terminal screen splits it and leaves the sidebar order alone', async () => {
    const opened: string[] = []
    for (const title of ['Split left', 'Split right']) opened.push((await call('POST', '/api/terminals', { engine: 'claude', cwd: home, title })).id as string)
    const own = opened.map(id => `terminal:${id}`)
    const { page, puts } = await openTerminal(opened[0]!, 'Split left')
    const right = rowOf(page, 'Split right', '.sb-terms')
    await right.waitFor()
    const before = await termKeys(page, own)
    const box = (await right.boundingBox())!
    const one = (await rowOf(page, 'Term one', '.sb-terms').boundingBox())!
    const stage = (await page.locator('#drop-stage').boundingBox())!
    const dropSlot = async (): Promise<number> => page.locator('.sb-terms .sb-item').evaluateAll(items => items.findIndex(item => item.classList.contains('sb-drop')))
    const dropLine = async (): Promise<string> => page.locator('.sb-terms .sb-drop').evaluate(item => getComputedStyle(item, '::before').display)
    await page.mouse.move(box.x + 80, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + 80, one.y + 10, { steps: 12 })
    await page.waitForTimeout(300)
    expect(await dropSlot()).toBe(0)
    expect(await dropLine()).toBe('block')
    await page.mouse.move(stage.x + stage.width * 0.8, stage.y + stage.height * 0.3, { steps: 16 })
    await page.waitForTimeout(300)
    expect(await page.locator('#drop-stage').getAttribute('data-dragging')).toBe('true')
    expect(await page.locator('#drop-right').getAttribute('data-hot')).toBe('true')
    expect(await dropSlot()).toBe(0)
    expect(await dropLine()).toBe('none')
    await page.mouse.up()
    await page.waitForTimeout(700)
    expect(await page.locator('#live-stage .pane-title').allTextContents()).toEqual(['Split left', 'Split right'])
    expect(await page.locator('#drop-stage').getAttribute('data-dragging')).toBe('false')
    expect(await termKeys(page, own)).toEqual(before)
    expect(puts).toEqual([])
    expect(await pinnedTerminals()).toEqual(['terminal:seed-one', 'terminal:seed-two'])
    await page.context().close()
    for (const id of opened) await call('DELETE', `/api/terminals/${id}`)
  }, 60000)

  test('a live terminal row let go right after one move onto the terminal screen still splits', async () => {
    const opened: string[] = []
    for (const title of ['Flick left', 'Flick right']) opened.push((await call('POST', '/api/terminals', { engine: 'claude', cwd: home, title })).id as string)
    const { page, puts } = await openTerminal(opened[0]!, 'Flick left')
    const right = rowOf(page, 'Flick right', '.sb-terms')
    await right.waitFor()
    const box = (await right.boundingBox())!
    const stage = (await page.locator('#drop-stage').boundingBox())!
    await page.mouse.move(box.x + 80, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(stage.x + stage.width * 0.8, stage.y + stage.height * 0.3)
    await page.waitForTimeout(200)
    await page.mouse.up()
    await page.waitForTimeout(700)
    expect(await page.locator('#live-stage .pane-title').allTextContents()).toEqual(['Flick left', 'Flick right'])
    expect(puts).toEqual([])
    await page.context().close()
    for (const id of opened) await call('DELETE', `/api/terminals/${id}`)
  }, 60000)

  test('on a phone, a long press let go without moving opens the menu, and the next tap still works', async () => {
    const page = await open(IPHONE)
    const box = (await page.locator('.sb-bots .sb-row', { hasText: 'Alpha bot' }).boundingBox())!
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + 120, y: box.y + box.height / 2 }] })
    await page.waitForTimeout(650)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await page.waitForTimeout(700)
    expect(await page.locator('.touch-sheet .row-menu [role="menuitem"]').allTextContents()).toEqual(['Unpin', 'Move down'])
    await page.locator('.touch-sheet-close').tap()
    expect(await historyOpens(page, true)).toBe(true)
    await page.context().close()
  }, 60000)

  test('on a phone, the menu of a row at the bottom of the list opens as a sheet fully on screen', async () => {
    const page = await open(IPHONE)
    const row = rowOf(page, 'Term two', '.sb-terms')
    await row.evaluate(element => {
      const list = element.closest('.sb-list')!
      list.scrollTop += element.getBoundingClientRect().bottom - (list.getBoundingClientRect().bottom - 40)
    })
    const box = (await row.boundingBox())!
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + 120, y: box.y + box.height / 2 }] })
    await page.waitForTimeout(650)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await page.waitForTimeout(700)
    expect(await page.locator('.touch-sheet .row-menu [role="menuitem"]').allTextContents()).toEqual(['Unpin', 'Move up'])
    const hidden = await page.evaluate(() => [...document.querySelectorAll('.touch-sheet [role="menuitem"]')].filter(item => { const box = item.getBoundingClientRect(); return box.top < 0 || box.bottom > innerHeight }).map(item => item.textContent?.trim()))
    expect(hidden).toEqual([])
    await page.context().close()
  }, 60000)
})
