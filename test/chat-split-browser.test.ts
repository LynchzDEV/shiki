import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import type { Browser, Locator, Page } from 'playwright'

import { createApp } from '../server/index'

const chromiumPath = process.env.CHROMIUM_PATH ?? (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined)
const DESKTOP = { viewport: { width: 1440, height: 900 } }
const FULL = 'Up to 3 chats can share the screen. Close one to add another.'

describe.skipIf(chromiumPath === undefined)('splitting chats side by side in Chromium', () => {
  let dir: string
  let home: string
  let server: ReturnType<Awaited<ReturnType<typeof createApp>>['listen']>
  let base: string
  let browser: Browser
  const chats: Record<string, string> = {}

  const call = async (method: string, path: string, body?: unknown): Promise<Record<string, unknown>> => {
    const response = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
    return await response.json() as Record<string, unknown>
  }
  const bot = async (name: string, kind: string, look: { kind: string; palette: string }): Promise<string> => {
    const created = await call('POST', '/api/bots', { name, kind, presetId: null, description: `${name} helps`, engine: 'claude', model: null, allowedModels: [], instructions: '', starters: [], tools: { read: false, edit: false, web: false }, projects: [], roles: ['admin'], canAsk: [], limits: { maxRunMinutes: 10, answersPerDay: 100, generalAsks: 5 }, look })
    return (created.bot as { id: string }).id
  }

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'mc-split-'))
    home = await mkdtemp(join(homedir(), 'mc-split-home-'))
    await mkdir(join(home, 'work'))
    Object.assign(process.env, { SKD_CONFIG_DIR: dir, SKD_FAKE_ENGINES: '1', SKD_FAKE_CHAT_BRIDGE: '1' })
    server = (await createApp()).listen({ hostname: '127.0.0.1', port: 0 })
    base = `http://127.0.0.1:${server.server?.port}`
    browser = await (await import('playwright')).chromium.launch({ headless: true, executablePath: chromiumPath })
    await call('PUT', '/api/chat/home', { path: join(home, 'work') })
    const ids = [await bot('Moni bot', 'general', { kind: 'mochi', palette: 'mint' }), await bot('Kumo helper', 'preset', { kind: 'kumo', palette: 'sky' }), await bot('Hoshi', 'general', { kind: 'hoshi', palette: 'lilac' })]
    for (const [index, id] of ids.entries()) chats[['moni', 'kumo', 'hoshi'][index]!] = (await call('POST', '/api/jobs', { purpose: 'chat', bot: id, engine: 'claude', prompt: 'hello there' })).id as string
    const group = await call('POST', '/api/groups', { name: 'First group', bots: ids })
    chats.group = String((await call('POST', `/api/groups/${String(group.id)}/chats`, { message: 'hi all' })).chat)
    await new Promise(resolve => setTimeout(resolve, 1500))
  }, 60000)

  afterAll(async () => {
    await browser?.close()
    server?.stop()
    for (const name of ['SKD_CONFIG_DIR', 'SKD_FAKE_ENGINES', 'SKD_FAKE_CHAT_BRIDGE']) delete process.env[name]
    await rm(dir, { recursive: true, force: true })
    await rm(home, { recursive: true, force: true })
  })

  const titles = (page: Page): Promise<string[]> => page.locator('#live-stage .pane-title').allTextContents()
  const captions = (page: Page): Promise<string[]> => page.locator('#live-stage .pane-head small').allTextContents()
  const row = (page: Page, name: string, list = '.sb-bots'): Locator => page.locator(`${list} .sb-row`, { hasText: name }).first()

  async function drag(page: Page, from: Locator, target: string, fx: number, fy: number): Promise<void> {
    const box = (await from.boundingBox())!
    const to = (await page.locator(target).boundingBox())!
    const x = box.x + 80, y = box.y + box.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + 20, y, { steps: 4 })
    await page.mouse.move(to.x + to.width * fx, to.y + to.height * fy, { steps: 16 })
    await page.waitForTimeout(250)
    await page.mouse.up()
    await page.waitForTimeout(800)
  }

  async function openChat(): Promise<Page> {
    const page = await (await browser.newContext(DESKTOP)).newPage()
    await page.goto(`${base}/?chat=${chats.moni}`, { waitUntil: 'load' })
    await page.locator('#conversation:not([hidden])').waitFor()
    await row(page, 'Kumo helper').waitFor()
    await page.locator('#chat-head-name', { hasText: 'Moni bot' }).waitFor()
    return page
  }

  async function threeChats(): Promise<Page> {
    const page = await openChat()
    await drag(page, row(page, 'Kumo helper'), '.chat-container', 0.85, 0.4)
    await drag(page, row(page, 'First group', '.sb-groups'), '#drop-stage', 0.3, 0.85)
    return page
  }

  test('dropping a bot row on the right of an open chat puts both chats side by side, each with its own strip', async () => {
    const page = await openChat()
    await drag(page, row(page, 'Kumo helper'), '.chat-container', 0.85, 0.4)
    expect(await titles(page)).toEqual(['Moni bot', 'Kumo helper'])
    expect(await captions(page)).toEqual(['General', 'Preset'])
    expect(new URL(page.url()).hash).toBe('#split')
    expect(await page.locator('#live-stage .chat-pane iframe').evaluateAll(frames => frames.map(frame => new URL((frame as HTMLIFrameElement).src).search))).toEqual([`?chat=${chats.moni}&pane=1`, `?chat=${chats.kumo}&pane=1`])
    const pane = page.frameLocator('#live-stage .chat-pane iframe').first()
    await pane.locator('#chat-head-name', { hasText: 'Moni bot' }).waitFor()
    expect(await pane.locator('#sidebar').isVisible()).toBe(false)
    expect(await pane.locator('.canvas > .toolbar').isVisible()).toBe(false)
    const second = page.frameLocator('#live-stage .chat-pane iframe').nth(1)
    await second.locator('#message').fill('sent from a pane')
    await second.locator('#message').press('Enter')
    await second.locator('#messages', { hasText: 'sent from a pane' }).waitFor({ timeout: 5000 })
    await page.context().close()
  }, 60000)

  test('a group row dropped below makes a third pane; a fourth chat is refused with a toast and a typed draft survives closing a pane', async () => {
    const page = await threeChats()
    expect(await titles(page)).toEqual(['Moni bot', 'Kumo helper', 'First group'])
    expect(await captions(page)).toContain('Group · 3 bots')
    const first = page.frameLocator('.chat-pane[data-id^="chat:"] iframe').first()
    await first.locator('#message').fill('half-written draft')
    await drag(page, row(page, 'Hoshi'), '#drop-stage', 0.85, 0.4)
    expect(await titles(page)).toEqual(['Moni bot', 'Kumo helper', 'First group'])
    expect(await page.locator('#toast').textContent()).toBe(FULL)
    await page.locator('#live-stage .pane-head', { hasText: 'Kumo helper' }).locator('.close-split').click()
    await page.waitForTimeout(500)
    expect(await titles(page)).toEqual(['Moni bot', 'First group'])
    expect(await first.locator('#message').inputValue()).toBe('half-written draft')
    await page.context().close()
  }, 60000)

  test('the split comes back after a reload, without a chat that no longer loads', async () => {
    const page = await threeChats()
    await page.evaluate(([kumo]) => localStorage.setItem('skd.split', localStorage.getItem('skd.split')!.replaceAll(`chat:${kumo}`, 'chat:gone-chat')), [chats.kumo!])
    await page.reload({ waitUntil: 'load' })
    await page.locator('#live-stage .pane-title', { hasText: 'First group' }).waitFor()
    expect(await titles(page)).toEqual(['Moni bot', 'First group'])
    expect(new URL(page.url()).hash).toBe('#split')
    await page.context().close()
  }, 60000)

  test('closing panes down to one goes back to the normal chat view of the chat that is left', async () => {
    const page = await threeChats()
    for (const name of ['First group', 'Kumo helper']) {
      await page.locator('#live-stage .pane-head', { hasText: name }).locator('.close-split').click()
      await page.waitForTimeout(500)
    }
    expect(await page.locator('.canvas').getAttribute('data-live')).toBe('false')
    expect(await page.locator('#conversation').isVisible()).toBe(true)
    expect(await page.locator('#chat-head-name').textContent()).toBe('Moni bot')
    expect(new URL(page.url()).searchParams.get('chat')).toBe(chats.moni!)
    expect(await page.evaluate(() => localStorage.getItem('skd.split'))).toBeNull()
    expect(await page.locator('#live-stage iframe').count()).toBe(0)
    await page.context().close()
  }, 60000)

  test('on a phone the panes become chips; tapping one shows that pane', async () => {
    const page = await threeChats()
    await page.setViewportSize({ width: 390, height: 844 })
    await page.waitForTimeout(500)
    expect(await page.locator('#split-chips button').allTextContents()).toEqual(['Moni bot', 'Kumo helper', 'First group'])
    await page.locator('#split-chips button', { hasText: 'Kumo helper' }).click()
    await page.waitForTimeout(400)
    expect(await page.locator('#split-chips button[aria-pressed="true"]').allTextContents()).toEqual(['Kumo helper'])
    const shown = await page.locator('#live-stage .chat-pane').evaluateAll(panes => panes.filter(pane => pane.checkVisibility({ visibilityProperty: true }) && pane.getBoundingClientRect().width > 200).map(pane => (pane as HTMLElement).dataset.id))
    expect(shown).toEqual([`chat:${chats.kumo}`])
    await page.setViewportSize(DESKTOP.viewport)
    await page.waitForTimeout(400)
    expect(await page.locator('#split-chips').isHidden()).toBe(true)
    await page.context().close()
  }, 60000)
})
