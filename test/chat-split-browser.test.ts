import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import type { Browser, Locator, Page } from 'playwright'

import { createApp } from '../server/index'
import { closeTeamApps, teamApp } from './support/team-app'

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
  let botIds: string[] = []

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
    botIds = ids
    for (const [index, id] of ids.entries()) chats[['moni', 'kumo', 'hoshi'][index]!] = (await call('POST', '/api/jobs', { purpose: 'chat', bot: id, engine: 'claude', prompt: ['Moni topic', 'Kumo topic', 'Hoshi topic'][index] })).id as string
    for (const title of ['Second topic', 'Third topic', 'Fourth topic', 'Fifth topic']) {
      chats[title] = (await call('POST', '/api/jobs', { purpose: 'chat', bot: ids[0], engine: 'claude', prompt: 'hello there' })).id as string
      await call('PATCH', `/api/jobs/${chats[title]}`, { label: title, titleLocked: true })
    }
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
  const pageChat = (page: Page): Promise<{ chat: string | null; query: string | null; hash: string }> => page.evaluate(() => ({ chat: document.body.dataset.chat ?? null, query: new URL(location.href).searchParams.get('chat'), hash: location.hash }))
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

  async function openChat(device: typeof DESKTOP = DESKTOP): Promise<Page> {
    const page = await (await browser.newContext(device)).newPage()
    await page.goto(`${base}/?chat=${chats.moni}`, { waitUntil: 'load' })
    await page.locator('#conversation:not([hidden])').waitFor()
    await row(page, 'Kumo helper').waitFor()
    await page.locator('#chat-head-name', { hasText: 'Moni bot' }).waitFor()
    return page
  }

  async function threeChats(device: typeof DESKTOP = DESKTOP): Promise<Page> {
    const page = await openChat(device)
    await drag(page, row(page, 'Kumo helper'), '.chat-container', 0.85, 0.4)
    await drag(page, row(page, 'First group', '.sb-groups'), '#drop-stage', 0.3, 0.85)
    return page
  }

  test('keyboard history actions split chats of the same bot, focus existing panes and preserve the layout', async () => {
    const page = await openChat()
    try {
      await page.locator('#chat-chats').press('Enter')
      await page.getByRole('button', { name: 'Actions for Second topic' }).press('Enter')
      await page.getByRole('menuitem', { name: 'Open beside' }).press('Enter', { timeout: 3000 })
      const second = page.frameLocator(`[data-id="chat:${chats['Second topic']}"] iframe`)
      await second.locator('#message:focus').waitFor()
      expect(await titles(page)).toEqual(['Moni topic', 'Second topic'])
      expect(await captions(page)).toEqual(['Moni bot', 'Moni bot'])
      expect(await page.evaluate(() => document.activeElement?.tagName)).toBe('IFRAME')
      expect(await pageChat(page)).toEqual({ chat: null, query: null, hash: '#split' })
      const first = page.frameLocator(`[data-id="chat:${chats.moni}"] iframe`)
      await first.locator('#chat-chats').press('Enter')
      const thirdRow = first.getByRole('menuitem', { name: /Third topic/ })
      expect(await thirdRow.getAttribute('draggable')).toBeNull()
      expect(await thirdRow.getAttribute('class')).not.toContain('chats-pane-source')
      const watchDrags = (): void => {
        const seen: string[] = []
        Object.assign(window, { paneDragEvents: seen })
        addEventListener('quiet:pane-drag', () => seen.push('drag'), true)
        new MutationObserver(() => { if ('paneDrag' in document.body.dataset) seen.push('flag') }).observe(document.body, { attributes: true, attributeFilter: ['data-pane-drag'] })
      }
      const paneFrame = page.frames().find(frame => frame.url().includes(`chat=${chats.moni}`) && frame.url().includes('pane=1'))!
      await Promise.all([page.evaluate(watchDrags), paneFrame.evaluate(watchDrags)])
      const rowBox = (await thirdRow.boundingBox())!
      const stageBox = (await page.locator('#live-stage').boundingBox())!
      await page.mouse.move(rowBox.x + 20, rowBox.y + rowBox.height / 2)
      await page.mouse.down()
      await page.mouse.move(stageBox.x + stageBox.width * 0.85, stageBox.y + stageBox.height * 0.4, { steps: 12 })
      await page.mouse.up()
      await page.waitForTimeout(300)
      const seenIn = (target: { evaluate: Page['evaluate'] }): Promise<string[]> => target.evaluate(() => (window as unknown as { paneDragEvents: string[] }).paneDragEvents)
      expect(await seenIn(page)).toEqual([])
      expect(await seenIn(paneFrame)).toEqual([])
      expect(await page.locator('#live-stage .chat-pane iframe').count()).toBe(2)
      if (await first.locator('#chat-chats').getAttribute('aria-expanded') !== 'true') await first.locator('#chat-chats').press('Enter')
      await thirdRow.press('Enter')
      const third =page.frameLocator(`[data-id="chat:${chats['Third topic']}"] iframe`)
      await third.locator('#message:focus').waitFor()
      const chatFrames = page.locator('#live-stage .chat-pane iframe')
      const [firstBox, thirdBox, secondBox] = await Promise.all([chats.moni, chats['Third topic'], chats['Second topic']].map(id => page.locator(`[data-id="chat:${id}"] iframe`).boundingBox()))
      expect(firstBox!.x).toBeLessThan(thirdBox!.x)
      expect(thirdBox!.x).toBeLessThan(secondBox!.x)
      const saved = await page.evaluate(() => localStorage.getItem('skd.split'))
      await third.locator('#chat-chats').press('Enter')
      await third.getByRole('menuitem', { name: /Fourth topic/ }).press('Enter')
      await third.getByRole('menuitem', { name: /Fourth topic/ }).and(third.locator(':focus')).waitFor()
      expect(await page.locator('#toast').textContent()).toBe(FULL)
      expect(await chatFrames.count()).toBe(3)
      expect(await page.evaluate(() => localStorage.getItem('skd.split'))).toBe(saved)
      await third.getByRole('menuitem', { name: /Second topic/ }).press('Enter')
      await second.locator('#message:focus').waitFor()
      await page.reload()
      await second.locator('#message').waitFor()
      expect((await titles(page)).sort()).toEqual(['Moni topic', 'Second topic', 'Third topic'])
      await page.setViewportSize({ width: 390, height: 844 })
      await page.locator('#split-chips button', { hasText: 'Second topic' }).click()
      expect(await page.locator('#split-chips button[aria-pressed="true"]').textContent()).toBe('Second topic')
      expect(await second.locator('#chat-chats').isVisible()).toBe(false)
    } finally {
      await page.context().close()
    }
  }, 60000)

  test('a hidden split keeps its terminal and gives keyboard focus to the added chat', async () => {
    const terminal = await call('POST', '/api/terminals', { engine: 'claude', cwd: join(home, 'work'), title: 'Split terminal' })
    const page = await openChat()
    const chooseBeside = async (title: string): Promise<void> => {
      await page.locator('#chat-chats').press('Enter')
      await page.getByRole('button', { name: `Actions for ${title}` }).press('Enter')
      await page.getByRole('menuitem', { name: 'Open beside' }).press('Enter')
    }
    try {
      const terminalRow = row(page, 'Split terminal', '.sb-terms')
      await terminalRow.waitFor()
      await drag(page, terminalRow, '.chat-container', 0.85, 0.4)
      expect(await titles(page)).toEqual(['Moni topic', 'Split terminal'])
      await page.evaluate(chat => dispatchEvent(new CustomEvent('quiet:open-chat', { detail: chat })), chats['Fourth topic'])
      await chooseBeside('Second topic')
      const second = page.frameLocator(`[data-id="chat:${chats['Second topic']}"] iframe`)
      await second.locator('#message:focus').waitFor()
      await page.waitForTimeout(500)
      expect(await page.evaluate(() => document.activeElement?.tagName)).toBe('IFRAME')
      expect(await second.locator('#message:focus').count()).toBe(1)
      expect((await titles(page)).sort()).toEqual(['Moni topic', 'Second topic', 'Split terminal'])
      expect(await pageChat(page)).toEqual({ chat: null, query: null, hash: '#split' })
      await second.locator('#chat-chats').press('Enter')
      await second.getByRole('menuitem', { name: /Third topic/ }).press('Enter')
      await page.frameLocator(`[data-id="chat:${chats['Third topic']}"] iframe`).locator('#message:focus').waitFor()
      await page.evaluate(chat => dispatchEvent(new CustomEvent('quiet:open-chat', { detail: chat })), chats['Fifth topic'])
      const saved = await page.evaluate(() => localStorage.getItem('skd.split'))
      await chooseBeside('Fourth topic')
      expect(await page.locator(`.chats-item[data-id="${chats['Fourth topic']}"] .chats-open:focus`).count()).toBe(1)
      expect(await page.locator('#toast').textContent()).toBe(FULL)
      expect(await page.locator('.canvas').getAttribute('data-live')).toBe('false')
      expect(await page.evaluate(() => localStorage.getItem('skd.split'))).toBe(saved)
    } finally {
      await page.context().close()
      await call('DELETE', `/api/terminals/${terminal.id}`)
    }
  }, 60000)

  test('a terminal that connects after Open beside reopens its hidden split leaves focus in the new chat composer', async () => {
    const terminal = await call('POST', '/api/terminals', { engine: 'claude', cwd: join(home, 'work'), title: 'Late terminal' })
    const page = await (await browser.newContext(DESKTOP)).newPage()
    await page.addInitScript(() => {
      const held: Array<() => void> = []
      const state = window as unknown as { releaseTerminalOpen: () => void; terminalOpened: boolean; holdTerminalOpen: boolean }
      Object.assign(state, { holdTerminalOpen: true, terminalOpened: false, releaseTerminalOpen: () => { state.holdTerminalOpen = false; for (const run of held.splice(0)) run() } })
      window.WebSocket = class extends WebSocket {
        constructor(url: string | URL, protocols?: string | string[]) {
          super(url, protocols)
          if (!String(url).includes('/ws/terminal/')) return
          let onopen: ((event: Event) => void) | null = null
          Object.defineProperty(this, 'onopen', { get: () => onopen, set: (handler: ((event: Event) => void) | null) => { onopen = handler } })
          this.addEventListener('open', event => {
            const run = (): void => { onopen?.call(this, event); state.terminalOpened = true }
            if (state.holdTerminalOpen) held.push(run)
            else run()
          })
        }
      }
    })
    try {
      await page.goto(`${base}/?chat=${chats.moni}`, { waitUntil: 'load' })
      await page.locator('#conversation:not([hidden])').waitFor()
      const terminalRow = row(page, 'Late terminal', '.sb-terms')
      await terminalRow.waitFor()
      await drag(page, terminalRow, '.chat-container', 0.85, 0.4)
      expect(await titles(page)).toEqual(['Moni topic', 'Late terminal'])
      await page.evaluate(chat => dispatchEvent(new CustomEvent('quiet:open-chat', { detail: chat })), chats['Fourth topic'])
      expect(await page.locator('.canvas').getAttribute('data-live')).toBe('false')
      await page.locator('#chat-chats').press('Enter')
      await page.getByRole('button', { name: 'Actions for Second topic' }).press('Enter')
      await page.getByRole('menuitem', { name: 'Open beside' }).press('Enter')
      const second = page.frameLocator(`[data-id="chat:${chats['Second topic']}"] iframe`)
      await second.locator('#message:focus').waitFor()
      expect(await page.evaluate(() => (window as unknown as { terminalOpened: boolean }).terminalOpened)).toBe(false)
      await page.evaluate(() => (window as unknown as { releaseTerminalOpen: () => void }).releaseTerminalOpen())
      await page.waitForFunction(() => (window as unknown as { terminalOpened: boolean }).terminalOpened)
      await page.waitForTimeout(300)
      expect(await page.locator(`.term-host[data-id="${String(terminal.id)}"] .xterm-helper-textarea:focus`).count()).toBe(0)
      expect(await page.evaluate(id => document.activeElement === document.querySelector(`[data-id="chat:${id}"] iframe`), chats['Second topic'])).toBe(true)
      expect(await second.locator('#message:focus').count()).toBe(1)
    } finally {
      await page.context().close()
      await call('DELETE', `/api/terminals/${terminal.id}`)
    }
  }, 60000)

  test('a group chat opened as a pane keeps the sidebar title until its own thread loads', async () => {
    const jobs = (await call('GET', '/api/jobs')).jobs as Array<{ id: string; label?: string }>
    const ownTitle = jobs.find(job => job.id === chats.group)?.label ?? ''
    expect(ownTitle).not.toBe('')
    const page = await openChat()
    let release: () => void = () => {}
    const held = new Promise<void>(resolve => { release = resolve })
    let requested: () => void = () => {}
    const threadAsked = new Promise<void>(resolve => { requested = resolve })
    await page.route(`**/api/jobs/${chats.group}/thread*`, async route => { requested(); await held; await route.continue() })
    try {
      const groupsLoaded = page.waitForResponse(response => new URL(response.url()).pathname === '/api/groups' && response.frame() !== page.mainFrame())
      await drag(page, row(page, 'First group', '.sb-groups'), '.chat-container', 0.85, 0.4)
      await Promise.all([threadAsked, groupsLoaded])
      await page.waitForTimeout(300)
      const heldTitles = await titles(page)
      expect(heldTitles).toHaveLength(2)
      expect(heldTitles[1]).toBe(ownTitle)
      release()
      await page.locator('#live-stage .pane-title', { hasText: ownTitle }).waitFor({ timeout: 5000 })
      expect((await titles(page))[1]).toBe(ownTitle)
    } finally {
      release()
      await page.context().close()
    }
  }, 60000)

  test('Open beside while the main group thread is still loading keeps the current group chat', async () => {
    const own = await call('POST', '/api/groups', { name: 'Hold group', bots: botIds })
    const current = String((await call('POST', `/api/groups/${String(own.id)}/chats`, { message: 'first round' })).chat)
    const sibling = String((await call('POST', `/api/groups/${String(own.id)}/chats`, { message: 'another round' })).chat)
    await call('PATCH', `/api/jobs/${current}`, { label: 'Group current', titleLocked: true })
    await call('PATCH', `/api/jobs/${sibling}`, { label: 'Group sibling', titleLocked: true })
    const page = await (await browser.newContext(DESKTOP)).newPage()
    let release: () => void = () => {}
    const held = new Promise<void>(resolve => { release = resolve })
    let requested: () => void = () => {}
    const threadAsked = new Promise<void>(resolve => { requested = resolve })
    await page.route(`**/api/jobs/${current}/thread*`, async route => { requested(); await held; await route.continue() })
    try {
      await page.goto(`${base}/?chat=${current}`, { waitUntil: 'load' })
      await threadAsked
      await page.locator('#chat-chats').press('Enter')
      await page.getByRole('button', { name: 'Actions for Group sibling' }).press('Enter')
      await page.getByRole('menuitem', { name: 'Open beside' }).press('Enter')
      await page.locator('#live-stage .pane-title', { hasText: 'Group sibling' }).waitFor()
      expect(await titles(page)).toEqual(['Group current', 'Group sibling'])
      release()
      await page.locator('#live-stage .chat-pane iframe').nth(1).waitFor()
      expect(await page.locator('#live-stage .chat-pane iframe').count()).toBe(2)
      const ids = await page.locator('#live-stage .chat-pane').evaluateAll(panes => panes.map(pane => pane.getAttribute('data-id')))
      expect(ids).toEqual([`chat:${current}`, `chat:${sibling}`])
    } finally {
      release()
      await page.context().close()
    }
  }, 60000)

  test('Open beside after switching chats titles the current pane with the switched-to chat while it loads', async () => {
    const page = await openChat()
    const secondId = chats['Second topic']!
    let release: () => void = () => {}
    const held = new Promise<void>(resolve => { release = resolve })
    let requested: () => void = () => {}
    const threadAsked = new Promise<void>(resolve => { requested = resolve })
    await page.route(`**/api/jobs/${secondId}/thread*`, async route => { requested(); await held; await route.continue() })
    try {
      await page.locator('#chat-chats').press('Enter')
      await page.locator(`.chats-item[data-id="${secondId}"] .chats-open`).click()
      await threadAsked
      await page.locator('#chat-chats').press('Enter')
      await page.getByRole('button', { name: 'Actions for Third topic' }).press('Enter')
      await page.getByRole('menuitem', { name: 'Open beside' }).press('Enter')
      await page.locator('#live-stage .pane-title', { hasText: 'Third topic' }).waitFor()
      expect(await titles(page)).toEqual(['Second topic', 'Third topic'])
      release()
      await page.locator('#live-stage .chat-pane iframe').nth(1).waitFor()
    } finally {
      release()
      await page.context().close()
    }
  }, 60000)

  test('pane messages require the correct origin and frame', async () => {
    const page = await openChat()
    try {
      await page.locator('#chat-chats').press('Enter')
      await page.getByRole('button', { name: 'Actions for Second topic' }).press('Enter')
      await page.getByRole('menuitem', { name: 'Open beside' }).press('Enter')
      const selector = `[data-id="chat:${chats['Second topic']}"] iframe`
      await page.frameLocator(selector).locator('#message:focus').waitFor()
      await page.evaluate(({ selector, chat }) => {
        const pane = document.querySelector<HTMLIFrameElement>(selector)!.contentWindow
        for (const [source, origin] of [[window, location.origin], [pane, 'https://example.invalid']] as const) {
          dispatchEvent(new MessageEvent('message', { source, origin, data: { type: 'skd:pane-open', chat } }))
          dispatchEvent(new MessageEvent('message', { source, origin, data: { type: 'skd:pane-head', head: { chat, title: 'Wrong title' } } }))
        }
      }, { selector, chat: chats['Third topic']! })
      expect(await titles(page)).toEqual(['Moni topic', 'Second topic'])

      const thirdId = chats['Third topic']!
      let release: () => void = () => {}
      const held = new Promise<void>(resolve => { release = resolve })
      let requested: () => void = () => {}
      const threadAsked = new Promise<void>(resolve => { requested = resolve })
      await page.route(`**/api/jobs/${thirdId}/thread*`, async route => { requested(); await held; await route.continue() })
      await page.evaluate(id => dispatchEvent(new CustomEvent('quiet:open-beside', { detail: { source: { id: `chat:${id}`, header: { title: 'Third topic', caption: 'Moni bot' } } } })), thirdId)
      await threadAsked
      const thirdFrame = page.locator(`[data-id="chat:${thirdId}"] iframe`)
      const forged = await page.evaluate(async (thirdId) => {
        const frame = document.querySelector<HTMLIFrameElement>(`[data-id="chat:${thirdId}"] iframe`)!
        const focusedWith = async (source: Window | null, from: string): Promise<boolean> => {
          dispatchEvent(new MessageEvent('message', { source, origin: from, data: { type: 'skd:pane-ready', chat: thirdId } }))
          await new Promise(resolve => requestAnimationFrame(resolve))
          return document.activeElement === frame
        }
        return { wrongSender: await focusedWith(window, location.origin), wrongOrigin: await focusedWith(frame.contentWindow, 'https://example.invalid') }
      }, thirdId)
      expect(forged).toEqual({ wrongSender: false, wrongOrigin: false })
      release()
      await thirdFrame.evaluate(frame => new Promise<void>(resolve => { const check = (): void => document.activeElement === frame ? resolve() : requestAnimationFrame(check); check() }))
      await page.unroute(`**/api/jobs/${thirdId}/thread*`)

      const second = page.frameLocator(selector)
      await second.locator('#chat-chats').press('Enter')
      const menuStayedOpen = await second.locator('body').evaluate((_, id) => {
        const open = document.querySelector<HTMLElement>(`.chats-item[data-id="${id}"] .chats-open`)
        const button = document.getElementById('chat-chats')!
        const spoof = (source: Window | null, origin: string): void => { dispatchEvent(new MessageEvent('message', { source, origin, data: { type: 'skd:pane-open-result', chat: id, result: 'added' } })) }
        open!.click()
        spoof(window, location.origin)
        spoof(window.parent, 'https://example.invalid')
        return button.getAttribute('aria-expanded') === 'true'
      }, chats['Fourth topic']!)
      expect(menuStayedOpen).toBe(true)
    } finally {
      await page.context().close()
    }
  }, 60000)

  for (const [direction, x, y] of [['right', 0.85, 0.4], ['bottom', 0.3, 0.85]] as const) {
    test(`dragging a history row to the ${direction} splits the current chat`, async () => {
      const page = await openChat()
      try {
        await page.locator('#chat-chats').click()
        const source = page.getByRole('menuitem', { name: /Second topic/ })
        await drag(page, source, '.chat-container', x, y)
        expect(await titles(page)).toEqual(['Moni topic', 'Second topic'])
        await page.frameLocator(`[data-id="chat:${chats['Second topic']}"] iframe`).locator('#message:focus').waitFor()
        expect(await pageChat(page)).toEqual({ chat: null, query: null, hash: '#split' })
        expect(new URL(page.url()).hash).toBe('#split')
        expect(await page.locator('body').getAttribute('data-pane-drag')).toBeNull()
      } finally {
        await page.context().close()
      }
    }, 60000)
  }

  test('releasing a chat that is not in the split over the stage centre cancels the drop', async () => {
    const page = await openChat()
    try {
      await page.evaluate(() => {
        const seen: boolean[] = []
        Object.assign(window, { paneDragCancels: seen })
        addEventListener('quiet:pane-drag', event => seen.push((event as CustomEvent<{ cancel?: boolean }>).detail.cancel === true), true)
      })
      await page.locator('#chat-chats').click()
      await drag(page, page.getByRole('menuitem', { name: /Second topic/ }), '.chat-container', 0.4, 0.4)
      expect(await page.evaluate(() => (window as unknown as { paneDragCancels: boolean[] }).paneDragCancels.at(-1))).toBe(true)
      expect(await titles(page)).toEqual([])
      expect(await page.locator('#live-stage .chat-pane iframe').count()).toBe(0)
      expect(await page.locator('body').getAttribute('data-pane-drag')).toBeNull()
      expect(await page.locator('.drop-zone[data-hot="true"]').count()).toBe(0)
      expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe('IFRAME')
      expect(await pageChat(page)).toEqual({ chat: chats.moni!, query: chats.moni!, hash: '' })
    } finally {
      await page.context().close()
    }
  }, 60000)

  test('releasing a chat that is already shown over the stage centre leaves the split and its focus alone', async () => {
    const page = await openChat()
    try {
      await drag(page, row(page, 'Kumo helper'), '.chat-container', 0.85, 0.4)
      expect(await titles(page)).toEqual(['Moni topic', 'Kumo topic'])
      const focusedChat = (): Promise<string | null> => page.evaluate(() => document.activeElement?.closest('[data-id]')?.getAttribute('data-id') ?? null)
      await page.waitForFunction(kumo => document.activeElement?.closest('[data-id]')?.getAttribute('data-id') === kumo, `chat:${chats.kumo}`)
      await page.locator(`[data-id="chat:${chats.moni}"] iframe`).focus()
      expect(await focusedChat()).toBe(`chat:${chats.moni}`)
      await page.evaluate(() => {
        const seen: boolean[] = []
        Object.assign(window, { paneDragCancels: seen })
        addEventListener('quiet:pane-drag', event => seen.push((event as CustomEvent<{ cancel?: boolean }>).detail.cancel === true), true)
      })
      await drag(page, row(page, 'Kumo helper'), '#drop-stage', 0.4, 0.4)
      expect(await page.evaluate(() => (window as unknown as { paneDragCancels: boolean[] }).paneDragCancels)).toContain(true)
      expect(await titles(page)).toEqual(['Moni topic', 'Kumo topic'])
      expect(await page.locator('#live-stage .chat-pane iframe').count()).toBe(2)
      expect(await focusedChat()).not.toBe(`chat:${chats.kumo}`)
      expect(await page.locator('body').getAttribute('data-pane-drag')).toBeNull()
      expect(await page.locator('.drop-zone[data-hot="true"]').count()).toBe(0)
    } finally {
      await page.context().close()
    }
  }, 60000)

  test('history drags clear the preview on Escape and pointercancel', async () => {
    const page = await openChat()
    try {
      for (const cancel of ['Escape', 'pointercancel']) {
        const button = page.locator('#chat-chats')
        if (await button.getAttribute('aria-expanded') !== 'true') await button.click()
        const source = await page.getByRole('menuitem', { name: /Second topic/ }).boundingBox()
        const target = await page.locator('#chat-drop').boundingBox()
        await page.mouse.move(source!.x + 20, source!.y + source!.height / 2)
        await page.mouse.down()
        await page.mouse.move(target!.x + target!.width * 0.85, target!.y + target!.height * 0.4, { steps: 10 })
        await page.locator('#chat-drop .right[data-hot="true"]').waitFor()
        if (cancel === 'Escape') await page.keyboard.press('Escape')
        else await page.evaluate(() => dispatchEvent(new PointerEvent('pointercancel')))
        await page.mouse.up()
        expect(await page.locator('#chat-drop .right').getAttribute('data-hot')).toBe('false')
        expect(await page.locator('body').getAttribute('data-pane-drag')).toBeNull()
        expect(await titles(page)).toEqual([])
        expect(new URL(page.url()).searchParams.get('chat')).toBe(chats.moni!)
      }
    } finally {
      await page.context().close()
    }
  }, 60000)

  test('Flow and Agents follow the chat pane that was used last', async () => {
    const page = await openChat()
    const asked: string[] = []
    page.on('request', request => { const url = new URL(request.url()); if (url.pathname === '/api/studio/events' || (url.pathname === '/api/jobs' && url.searchParams.has('chat'))) asked.push(`${url.pathname}${url.search}`) })
    const latest = async (path: string, chat: string): Promise<void> => {
      const wanted = `${path}?chat=${encodeURIComponent(chat)}`
      for (let i = 0; i < 100 && asked.filter(entry => entry.startsWith(`${path}?`)).at(-1) !== wanted; i++) await page.waitForTimeout(50)
      expect(asked.filter(entry => entry.startsWith(`${path}?`)).at(-1)).toBe(wanted)
    }
    await page.locator('#toggle-flow').click()
    await latest('/api/studio/events', chats.moni!)
    await drag(page, row(page, 'Kumo helper'), '.chat-container', 0.85, 0.4)
    await latest('/api/studio/events', chats.kumo!)
    await page.frameLocator('#live-stage .chat-pane iframe').first().locator('#message').click()
    await latest('/api/studio/events', chats.moni!)
    await page.locator('#open-agents').click()
    await latest('/api/jobs', chats.moni!)
    await page.frameLocator('#live-stage .chat-pane iframe').nth(1).locator('#message').click()
    await latest('/api/studio/events', chats.kumo!)
    await latest('/api/jobs', chats.kumo!)
    expect(await page.locator('#flow').isVisible()).toBe(true)
    await page.context().close()
  }, 60000)

  test('after a reload brings the split back, Flow shows the active chat pane and stays on it', async () => {
    const context = await browser.newContext(DESKTOP)
    await context.addInitScript(() => {
      const Original = window.EventSource
      const opened: EventSource[] = []
      ;(window as unknown as { flowStreams: () => string[] }).flowStreams = () => opened.filter(source => source.readyState !== 2 && source.url.includes('/api/studio/events')).map(source => new URL(source.url).search)
      window.EventSource = class extends Original { constructor(url: string | URL, init?: EventSourceInit) { super(url, init); opened.push(this) } } as typeof EventSource
    })
    const page = await context.newPage()
    const open = async (): Promise<string[]> => await page.evaluate(() => (window as unknown as { flowStreams: () => string[] }).flowStreams())
    const settles = async (wanted: string): Promise<void> => {
      for (let i = 0; i < 60 && JSON.stringify(await open()) !== JSON.stringify([wanted]); i++) await page.waitForTimeout(50)
      await page.waitForTimeout(1500)
      expect(await open()).toEqual([wanted])
    }
    await page.goto(`${base}/?chat=${chats.moni}`, { waitUntil: 'load' })
    await row(page, 'Kumo helper').waitFor()
    await drag(page, row(page, 'Kumo helper'), '.chat-container', 0.85, 0.4)
    await page.locator('#toggle-flow').click()
    await settles(`?chat=${chats.kumo}`)
    await page.reload({ waitUntil: 'load' })
    await page.locator('#live-stage .chat-pane iframe').nth(1).waitFor()
    await page.locator('#toggle-flow').click()
    await page.frameLocator('#live-stage .chat-pane iframe').first().locator('#message').click()
    await settles(`?chat=${chats.moni}`)
    await page.frameLocator('#live-stage .chat-pane iframe').nth(1).locator('#message').click()
    await settles(`?chat=${chats.kumo}`)
    await context.close()
  }, 60000)

  test('Flow follows Open beside and moves between a terminal pane and a chat pane both ways', async () => {
    const terminal = await call('POST', '/api/terminals', { engine: 'claude', cwd: join(home, 'work'), title: 'Flow terminal' })
    const page = await openChat()
    const streams: string[] = []
    page.on('request', request => { const url = new URL(request.url()); if (url.pathname === '/api/studio/events') streams.push(url.search) })
    const latest = async (wanted: string): Promise<void> => {
      for (let i = 0; i < 100 && streams.at(-1) !== wanted; i++) await page.waitForTimeout(50)
      expect(streams.at(-1)).toBe(wanted)
    }
    try {
      await page.locator('#toggle-flow').click()
      await page.locator('#chat-chats').press('Enter')
      await page.getByRole('button', { name: 'Actions for Second topic' }).press('Enter')
      await page.getByRole('menuitem', { name: 'Open beside' }).press('Enter')
      await latest(`?chat=${chats['Second topic']}`)
      await page.frameLocator(`[data-id="chat:${chats.moni}"] iframe`).locator('#message').click()
      await latest(`?chat=${chats.moni}`)
      await drag(page, row(page, 'Flow terminal', '.sb-terms'), '#drop-stage', 0.3, 0.85)
      await page.locator(`#live-stage [data-id="${String(terminal.id)}"]`).click()
      await latest(`?terminal=${String(terminal.id)}`)
      await page.frameLocator(`[data-id="chat:${chats.moni}"] iframe`).locator('#message').click()
      await latest(`?chat=${chats.moni}`)
      await page.locator(`#live-stage [data-id="${String(terminal.id)}"]`).click()
      await latest(`?terminal=${String(terminal.id)}`)
      expect(await page.locator('#flow').isVisible()).toBe(true)
    } finally {
      await page.context().close()
      await call('DELETE', `/api/terminals/${String(terminal.id)}`)
    }
  }, 60000)

  test('dropping a bot row on the right of an open chat puts both chats side by side, each with its own strip', async () => {
    const page = await openChat()
    await drag(page, row(page, 'Kumo helper'), '.chat-container', 0.85, 0.4)
    expect(await titles(page)).toEqual(['Moni topic', 'Kumo topic'])
    expect(await captions(page)).toEqual(['Moni bot', 'Kumo helper'])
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
    expect(await titles(page)).toEqual(['Moni topic', 'Kumo topic', 'hi all'])
    expect(await captions(page)).toContain('First group')
    const first = page.frameLocator('.chat-pane[data-id^="chat:"] iframe').first()
    await first.locator('#message').fill('half-written draft')
    await drag(page, row(page, 'Hoshi'), '#drop-stage', 0.85, 0.4)
    expect(await titles(page)).toEqual(['Moni topic', 'Kumo topic', 'hi all'])
    expect(await page.locator('#toast').textContent()).toBe(FULL)
    await page.locator('#live-stage .pane-head', { hasText: 'Kumo topic' }).locator('.close-split').click()
    await page.waitForTimeout(500)
    expect(await titles(page)).toEqual(['Moni topic', 'hi all'])
    expect(await first.locator('#message').inputValue()).toBe('half-written draft')
    await page.context().close()
  }, 60000)

  test('the split comes back after a reload, without a chat that no longer loads', async () => {
    const page = await threeChats()
    await page.evaluate(([kumo]) => localStorage.setItem('skd.split', localStorage.getItem('skd.split')!.replaceAll(`chat:${kumo}`, 'chat:gone-chat')), [chats.kumo!])
    await page.reload({ waitUntil: 'load' })
    await page.locator('#live-stage .pane-title', { hasText: 'hi all' }).waitFor()
    expect(await titles(page)).toEqual(['Moni topic', 'hi all'])
    expect(new URL(page.url()).hash).toBe('#split')
    await page.context().close()
  }, 60000)

  test('closing panes down to one goes back to the normal chat view of the chat that is left', async () => {
    const page = await threeChats()
    for (const name of ['hi all', 'Kumo topic']) {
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
    expect(await page.locator('#split-chips button').allTextContents()).toEqual(['Moni topic', 'Kumo topic', 'hi all'])
    await page.locator('#split-chips button', { hasText: 'Kumo topic' }).click()
    await page.waitForTimeout(400)
    expect(await page.locator('#split-chips button[aria-pressed="true"]').allTextContents()).toEqual(['Kumo topic'])
    const shown = await page.locator('#live-stage .chat-pane').evaluateAll(panes => panes.filter(pane => pane.checkVisibility({ visibilityProperty: true }) && pane.getBoundingClientRect().width > 200).map(pane => (pane as HTMLElement).dataset.id))
    expect(shown).toEqual([`chat:${chats.kumo}`])
    await page.setViewportSize(DESKTOP.viewport)
    await page.waitForTimeout(400)
    expect(await page.locator('#split-chips').isHidden()).toBe(true)
    await page.context().close()
  }, 60000)

  test('on the open Duo the panes become chips too, and a large screen gets the real split back', async () => {
    const page = await threeChats({ ...DESKTOP, hasTouch: true })
    await page.setViewportSize({ width: 951, height: 600 })
    await page.waitForTimeout(500)
    expect(await page.evaluate(() => document.documentElement.classList.contains('duo'))).toBe(true)
    expect(await page.locator('#split-chips button').allTextContents()).toEqual(['Moni topic', 'Kumo topic', 'hi all'])
    await page.locator('#split-chips button', { hasText: 'hi all' }).click()
    await page.waitForTimeout(400)
    expect(await page.locator('#split-chips button[aria-pressed="true"]').allTextContents()).toEqual(['hi all'])
    await page.setViewportSize(DESKTOP.viewport)
    await page.waitForTimeout(400)
    expect(await page.locator('#split-chips').isHidden()).toBe(true)
    const shown = await page.locator('#live-stage .chat-pane').evaluateAll(panes => panes.filter(pane => pane.checkVisibility({ visibilityProperty: true }) && pane.getBoundingClientRect().width > 100).length)
    expect(shown).toBe(3)
    await page.context().close()
  }, 60000)

  const labelledChat = async (botId: string, label: string): Promise<string> => {
    const id = (await call('POST', '/api/jobs', { purpose: 'chat', bot: botId, engine: 'claude', prompt: 'hello there' })).id as string
    await call('PATCH', `/api/jobs/${id}`, { label, titleLocked: true })
    return id
  }
  const threadPath = (id: string): string => `/api/jobs/${id}/thread`

  test('a new chat started from a loaded chat titles its pane with its own title, not the previous chat', async () => {
    const botId = await bot('Title bot', 'general', { kind: 'mochi', palette: 'peach' })
    const prior = await labelledChat(botId, 'Prior title')
    const sibling = await labelledChat(botId, 'Sibling title')
    const page = await (await browser.newContext(DESKTOP)).newPage()
    let release: () => void = () => {}
    const held = new Promise<void>(resolve => { release = resolve })
    let requested: () => void = () => {}
    const threadAsked = new Promise<void>(resolve => { requested = resolve })
    try {
      const priorLoaded = page.waitForResponse(response => new URL(response.url()).pathname === threadPath(prior))
      await page.goto(`${base}/?chat=${prior}`, { waitUntil: 'load' })
      await priorLoaded
      await page.locator('#chat-head-name', { hasText: 'Title bot' }).waitFor()
      await page.route('**/api/jobs/*/thread*', async route => {
        const id = new URL(route.request().url()).pathname.split('/')[3]
        if (id !== prior && id !== sibling) { requested(); await held }
        await route.continue()
      })
      await page.evaluate(id => {
        document.getElementById('new-chat')!.click()
        dispatchEvent(new CustomEvent('quiet:pick-bot', { detail: { botId: id } }))
      }, botId)
      await page.locator('#message').fill('Brand new title')
      await page.locator('#message').press('Enter')
      await threadAsked
      const made = await page.evaluate(() => document.body.dataset.chat ?? '')
      expect([prior, sibling, '']).not.toContain(made)
      await page.locator('#chat-chats').press('Enter')
      await page.getByRole('button', { name: 'Actions for Sibling title' }).press('Enter')
      await page.getByRole('menuitem', { name: 'Open beside' }).press('Enter')
      await page.locator('#live-stage .pane-title', { hasText: 'Sibling title' }).waitFor()
      expect(await titles(page)).toEqual(['Brand new title', 'Sibling title'])
      const madeLoaded = page.waitForResponse(response => new URL(response.url()).pathname === threadPath(made))
      release()
      await madeLoaded
      await page.locator('#live-stage .chat-pane iframe').nth(1).waitFor()
      await page.waitForTimeout(500)
      expect(await titles(page)).toEqual(['Brand new title', 'Sibling title'])
    } finally {
      release()
      await page.context().close()
    }
  }, 60000)

  test('a chat whose history title is empty shows Chat in its pane head while its thread loads', async () => {
    const botId = await bot('Blank bot', 'general', { kind: 'kumo', palette: 'mint' })
    const start = await labelledChat(botId, 'Blank start')
    const blank = (await call('POST', '/api/jobs', { purpose: 'chat', bot: botId, engine: 'claude', prompt: ' \nno title here' })).id as string
    await labelledChat(botId, 'Blank sibling')
    const history = (await call('GET', '/api/history')).items as Array<{ id: string; title: string }>
    expect(history.find(item => item.id === blank)?.title).toBe('')
    const page = await (await browser.newContext(DESKTOP)).newPage()
    let release: () => void = () => {}
    const held = new Promise<void>(resolve => { release = resolve })
    let requested: () => void = () => {}
    const threadAsked = new Promise<void>(resolve => { requested = resolve })
    try {
      await page.goto(`${base}/?chat=${start}`, { waitUntil: 'load' })
      await page.locator('#chat-head-name', { hasText: 'Blank bot' }).waitFor()
      await page.route(`**${threadPath(blank)}*`, async route => { requested(); await held; await route.continue() })
      await page.locator('#chat-chats').press('Enter')
      await page.locator(`.chats-item[data-id="${blank}"] .chats-open`).click()
      await threadAsked
      await page.locator('#chat-chats').press('Enter')
      await page.getByRole('button', { name: 'Actions for Blank sibling' }).press('Enter')
      await page.getByRole('menuitem', { name: 'Open beside' }).press('Enter')
      await page.locator('#live-stage .pane-title', { hasText: 'Blank sibling' }).waitFor()
      expect(await titles(page)).toEqual(['Chat', 'Blank sibling'])
      const blankLoaded = page.waitForResponse(response => new URL(response.url()).pathname === threadPath(blank))
      release()
      await blankLoaded
      await page.locator('#live-stage .chat-pane iframe').nth(1).waitFor()
      await page.waitForTimeout(500)
      expect(await titles(page)).toEqual(['Chat', 'Blank sibling'])
    } finally {
      release()
      await page.context().close()
    }
  }, 60000)

  test('Open beside right after starting a new group chat keeps the new chat while its thread and history load', async () => {
    const group = await call('POST', '/api/groups', { name: 'Race group', bots: botIds })
    const groupId = String(group.id)
    const existing = String((await call('POST', `/api/groups/${groupId}/chats`, { message: 'earlier round' })).chat)
    await call('PATCH', `/api/jobs/${existing}`, { label: 'Existing group chat', titleLocked: true })
    const page = await (await browser.newContext(DESKTOP)).newPage()
    let release: () => void = () => {}
    const held = new Promise<void>(resolve => { release = resolve })
    let requested: () => void = () => {}
    const threadAsked = new Promise<void>(resolve => { requested = resolve })
    let holdHistory = false
    await page.route('**/api/history*', async route => { if (holdHistory) await held; await route.continue() })
    try {
      await page.goto(`${base}/?group=${groupId}`, { waitUntil: 'load' })
      await page.locator('#chat-head-name', { hasText: 'Race group' }).waitFor()
      await page.locator('#chat-chats').press('Enter')
      await page.getByRole('button', { name: 'Actions for Existing group chat' }).waitFor()
      await page.keyboard.press('Escape')
      await page.route('**/api/jobs/*/thread*', async route => {
        if (new URL(route.request().url()).pathname !== threadPath(existing)) { requested(); await held }
        await route.continue()
      })
      holdHistory = true
      await page.waitForTimeout(600)
      await page.locator('#message').fill('Race opener')
      await page.locator('#message').press('Enter')
      await threadAsked
      const made = await page.evaluate(() => document.body.dataset.chat ?? '')
      expect(['', existing]).not.toContain(made)
      await call('PATCH', `/api/jobs/${made}`, { label: 'Race new chat', titleLocked: true })
      await page.locator('#chat-chats').press('Enter')
      await page.getByRole('button', { name: 'Actions for Existing group chat' }).press('Enter')
      await page.getByRole('menuitem', { name: 'Open beside' }).press('Enter')
      await page.locator('#live-stage .pane-title', { hasText: 'Existing group chat' }).waitFor({ state: 'attached' })
      expect(await titles(page)).toEqual(['Chat', 'Existing group chat'])
      const ids = await page.locator('#live-stage .chat-pane').evaluateAll(panes => panes.map(pane => pane.getAttribute('data-id')))
      expect(ids).toEqual([`chat:${made}`, `chat:${existing}`])
      release()
      await page.locator('#live-stage .pane-title', { hasText: 'Race new chat' }).waitFor({ timeout: 5000 })
      expect(await titles(page)).toEqual(['Race new chat', 'Existing group chat'])
    } finally {
      release()
      await page.context().close()
    }
  }, 60000)
})

describe.skipIf(chromiumPath === undefined)('a team member splitting chats of one bot in Chromium', () => {
  let server: ReturnType<Awaited<ReturnType<typeof teamApp>>['app']['listen']>
  let browser: Browser
  let base: string
  let cookie: string
  const chats: string[] = []

  beforeAll(async () => {
    const team = await teamApp()
    server = team.app.listen({ hostname: '127.0.0.1', port: 0 })
    base = `http://127.0.0.1:${server.server?.port}`
    cookie = await team.signIn('mai@kumo.co', 'long-password-2')
    const asAdmin = (path: string, body: unknown) => team.call('POST', path, { bearer: team.bearer, body }).then(response => response.json() as Promise<Record<string, any>>)
    const bot = await asAdmin('/api/bots', { name: 'Shared bot', kind: 'general', presetId: null, description: 'helps', engine: 'claude', model: null, allowedModels: [], instructions: '', starters: [], tools: { read: false, edit: false, web: false }, projects: [], roles: ['admin', 'biz'], canAsk: [], limits: { maxRunMinutes: 10, answersPerDay: 100, generalAsks: 5 }, look: { kind: 'mochi', palette: 'mint' } })
    for (const prompt of ['Member topic', 'Another topic', 'Third topic']) {
      const job = await (await team.call('POST', '/api/jobs', { cookie, body: { purpose: 'chat', bot: bot.bot.id, engine: 'claude', prompt } })).json() as { id: string }
      chats.push(job.id)
    }
    await new Promise(resolve => setTimeout(resolve, 1500))
    browser = await (await import('playwright')).chromium.launch({ headless: true, executablePath: chromiumPath })
  }, 60000)

  afterAll(async () => {
    await browser?.close()
    server?.stop()
    await closeTeamApps()
  })

  const memberPage = async (viewport: { width: number; height: number }, path: string): Promise<Page> => {
    const context = await browser.newContext({ viewport })
    await context.addCookies([{ name: cookie.split('=')[0]!, value: cookie.split('=').slice(1).join('='), url: base }])
    const page = await context.newPage()
    await page.goto(`${base}${path}`, { waitUntil: 'load' })
    return page
  }

  test('a narrow side-by-side pane keeps its header and N chats menu, and Open beside adds a pane', async () => {
    const page = await memberPage(DESKTOP.viewport, `/?chat=${chats[0]}`)
    try {
      expect(await page.locator('body').getAttribute('data-role')).not.toBe('admin')
      await page.locator('#chat-chats').press('Enter')
      await page.getByRole('button', { name: 'Actions for Another topic' }).press('Enter')
      await page.getByRole('menuitem', { name: 'Open beside' }).press('Enter', { timeout: 3000 })
      await page.locator('#live-stage .chat-pane iframe').nth(1).waitFor()
      const pane = page.frameLocator('#live-stage .chat-pane iframe').first()
      await pane.locator('#chat-head-name').waitFor()
      expect(await pane.locator('body').evaluate(body => innerWidth < 900 && body.dataset.role !== 'admin')).toBe(true)
      expect(await pane.locator('.chat-head').isVisible()).toBe(true)
      expect(await pane.locator('#chat-chats').isVisible()).toBe(true)
      await pane.locator('#chat-chats').press('Enter')
      await pane.getByRole('menuitem', { name: /Third topic/ }).press('Enter')
      await page.locator('#live-stage .chat-pane iframe').nth(2).waitFor()
      expect(await page.locator('#live-stage .chat-pane iframe').count()).toBe(3)
    } finally {
      await page.context().close()
    }
  }, 60000)

  test('on a phone the member chat header stays hidden', async () => {
    const page = await memberPage({ width: 390, height: 844 }, `/?chat=${chats[0]}`)
    try {
      await page.locator('#conversation:not([hidden])').waitFor()
      expect(await page.locator('.chat-head').isHidden()).toBe(true)
    } finally {
      await page.context().close()
    }
  }, 60000)
})
