import { existsSync, readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import type { Browser, BrowserContextOptions, Locator, Page } from 'playwright'

import { createApp } from '../server/index'
import { ShellPage, type Viewer } from '../server/views/shell'

const chromiumPath = process.env.CHROMIUM_PATH ?? (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined)
const CSS = readFileSync(join(import.meta.dir, '..', 'public', 'quiet.css'), 'utf8')
const ADMIN: Viewer = { teamMode: false, role: 'admin', user: null, terminal: true, listen: '127.0.0.1:7777' }
const staticShell = (): string => ShellPage({ workspaceDir: '/work', viewer: ADMIN })
  .replace('<link rel="stylesheet" href="/quiet.css">', () => `<style>${CSS}</style>`)
  .replace(/<script\b[^>]*src=[^>]*><\/script>/g, '')

const TOUCH: Record<string, BrowserContextOptions> = {
  382: { viewport: { width: 382, height: 600 }, hasTouch: true, isMobile: true },
  669: { viewport: { width: 669, height: 880 }, hasTouch: true, isMobile: true },
  951: { viewport: { width: 951, height: 600 }, hasTouch: true },
  390: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
}
const PHONES = ['382', '669', '390']
const LONG_NAME = `Shiki Maintainer ${'with a very long name '.repeat(6)}`

function showChat(name: string): void {
  document.querySelector<HTMLElement>('.canvas')!.dataset.screen = 'conversation'
  for (const section of document.querySelectorAll<HTMLElement>('.stage > section')) section.hidden = section.id !== 'conversation'
  document.getElementById('chat-head')!.hidden = false
  document.getElementById('chat-head-name')!.textContent = name
  const status = document.getElementById('chat-head-status')!
  status.textContent = 'Answering · editing composer-grow.ts'
  document.getElementById('chat-head-tile')!.innerHTML = '<shiki-spirit kind="mochi" palette="peach" size="28"></shiki-spirit>'
  const ai = document.getElementById('chat-ai')!
  ai.hidden = false
  ai.querySelector('select')!.innerHTML = '<option value="claude" title="Default">Claude</option><option value="codex" title="">Codex</option>'
  const chip = document.getElementById('chat-ai-chip')!
  chip.hidden = false
  chip.querySelector('span')!.textContent = 'Claude'
  const row = (document.getElementById('assistant-row') as HTMLTemplateElement).content.firstElementChild!.cloneNode(true) as HTMLElement
  row.querySelector('.msg-body')!.insertAdjacentHTML('beforeend', '<div class="md"><p>I’ll check how the composer reacts to the keyboard.</p></div>')
  document.getElementById('messages')!.replaceChildren(row)
}

function showMobileOnly(): void {
  for (const element of document.querySelectorAll<HTMLElement>('[data-mobile-only]')) element.hidden = !document.documentElement.classList.contains('mobile')
}

type HitProbe = { label: string; misses: string[] }
function hitAreas(selector: string): HitProbe[] {
  return [...document.querySelectorAll<HTMLElement>(selector)].filter(element => element.getClientRects().length > 0).map(element => {
    const box = element.getBoundingClientRect()
    const x = box.left + box.width / 2
    const y = box.top + box.height / 2
    const points: Array<[string, number, number]> = [['left', x - 21, y], ['right', x + 21, y], ['up', x, y - 21], ['down', x, y + 21]]
    const misses = points.filter(([, px, py]) => { const hit = document.elementFromPoint(px, py); return hit === null || (hit !== element && !element.contains(hit)) }).map(([side]) => side)
    return { label: element.getAttribute('aria-label') || element.textContent?.trim() || element.className, misses }
  })
}

describe.skipIf(chromiumPath === undefined)('mobile redesign, stage 1, static shell in Chromium', () => {
  let browser: Browser
  beforeAll(async () => { browser = await (await import('playwright')).chromium.launch({ headless: true, executablePath: chromiumPath }) })
  afterAll(async () => { await browser?.close() })

  async function shell(size: string): Promise<Page> {
    const page = await (await browser.newContext(TOUCH[size])).newPage()
    await page.setContent(staticShell())
    await page.evaluate(showMobileOnly)
    return page
  }

  for (const size of Object.keys(TOUCH)) {
    test(`at ${size} the page is marked as the mobile layout before the first paint, and as the open Duo only at 951`, async () => {
      const page = await shell(size)
      expect(await page.evaluate(() => [...document.documentElement.classList].filter(name => name === 'mobile' || name === 'duo'))).toEqual(size === '951' ? ['mobile', 'duo'] : ['mobile'])
      await page.context().close()
    })

    test(`at ${size} the chat top bar is one 48px row that never wraps, even with a long name`, async () => {
      const page = await shell(size)
      await page.evaluate(showChat, LONG_NAME)
      const bar = await page.evaluate(() => {
        const head = document.getElementById('chat-head')!
        const box = head.getBoundingClientRect()
        const parts = [...head.children].filter(child => child.getClientRects().length > 0).map(child => {
          const part = child.getBoundingClientRect()
          return { name: child.id || child.className, top: Math.round(part.top), bottom: Math.round(part.bottom), left: Math.round(part.left), right: Math.round(part.right) }
        }).sort((a, b) => a.left - b.left)
        return { height: Math.round(box.height), top: Math.round(box.top), bottom: Math.round(box.bottom), right: Math.round(box.right), parts, overflow: head.scrollWidth - head.clientWidth, page: document.documentElement.scrollWidth }
      })
      expect(bar.height).toBe(48)
      for (const part of bar.parts) {
        expect(part.top, part.name).toBeGreaterThanOrEqual(bar.top)
        expect(part.bottom, part.name).toBeLessThanOrEqual(bar.bottom)
        expect(part.right, part.name).toBeLessThanOrEqual(bar.right)
      }
      const order = ['round chat-head-nav', 'chat-head-tile', 'chat-head-text', 'chat-ai-chip', 'round chat-head-more']
      expect(bar.parts.map(part => part.name)).toEqual(size === '951' ? order.slice(1) : order)
      expect(bar.overflow).toBe(0)
      expect(bar.page).toBe(TOUCH[size]!.viewport!.width)
      await page.context().close()
    })

    test(`at ${size} chat text is 14px, the top bar title 15px and its status 11.5px`, async () => {
      const page = await shell(size)
      await page.evaluate(showChat, 'Shiki Maintainer')
      const sizes = await page.evaluate(() => {
        const style = (selector: string) => getComputedStyle(document.querySelector(selector)!)
        return { body: style('.chat .md').fontSize, title: style('#chat-head-name').fontSize, weight: style('#chat-head-name').fontWeight, status: style('#chat-head-status').fontSize }
      })
      expect(sizes).toEqual({ body: '14px', title: '15px', weight: '600', status: '11.5px' })
      await page.context().close()
    })

    test(`at ${size} every visible text box, textarea and select is at least 16px`, async () => {
      const page = await shell(size)
      for (const screen of ['welcome', 'conversation']) {
        if (screen === 'conversation') await page.evaluate(showChat, 'Shiki')
        const small = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('input:not([type="checkbox"], [type="radio"], [type="range"]), textarea, select')]
          .filter(field => field.getClientRects().length > 0 && parseFloat(getComputedStyle(field).fontSize) < 16)
          .map(field => field.id || field.className))
        expect(small, screen).toEqual([])
      }
      await page.context().close()
    })

    test(`at ${size} every top bar button draws its icon`, async () => {
      const page = await shell(size)
      await page.evaluate(showChat, 'Shiki')
      const blank = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('#chat-head button, .toolbar button')]
        .filter(button => button.checkVisibility())
        .filter(button => ![...button.querySelectorAll('svg')].some(icon => icon.getBoundingClientRect().width > 0) && button.innerText.trim() === '')
        .map(button => button.getAttribute('aria-label') || button.className))
      expect(blank).toEqual([])
      await page.context().close()
    })

    test(`at ${size} the top bar and composer buttons are real 44px tap areas`, async () => {
      const page = await shell(size)
      await page.evaluate(showChat, 'Shiki')
      const probes = await page.evaluate(hitAreas, '#chat-head :is(button), #composer :is(#attach-files, .send)')
      expect(probes.length).toBeGreaterThanOrEqual(4)
      for (const probe of probes) expect(probe.misses, probe.label).toEqual([])
      await page.context().close()
    })

    test(`at ${size} a file's remove button in the composer is a real 44px tap area`, async () => {
      const page = await shell(size)
      await page.evaluate(showChat, 'Shiki')
      await page.evaluate(() => {
        const tray = document.getElementById('attach-tray')!
        tray.innerHTML = '<span class="attach-chip"><span class="attach-icon"><svg><use href="#file-icon"/></svg></span><span class="attach-name">notes.md</span><button type="button" class="attach-remove" aria-label="Remove notes.md"><svg><use href="#close-icon"/></svg></button></span><span class="attach-chip"><span class="attach-icon"><svg><use href="#file-icon"/></svg></span><span class="attach-name">plan.md</span><button type="button" class="attach-remove" aria-label="Remove plan.md"><svg><use href="#close-icon"/></svg></button></span>'
        tray.hidden = false
      })
      const probes = await page.evaluate(hitAreas, '#attach-tray .attach-remove')
      expect(probes.length).toBe(2)
      for (const probe of probes) expect(probe.misses, probe.label).toEqual([])
      await page.context().close()
    })

    test(`at ${size} the composer is one 44px line at rest with the paperclip on the left and send on the right`, async () => {
      const page = await shell(size)
      await page.evaluate(showChat, 'Shiki')
      const layout = await page.evaluate(() => {
        const left = (selector: string) => Math.round(document.querySelector(selector)!.getBoundingClientRect().left)
        return { message: Math.round(document.getElementById('message')!.getBoundingClientRect().height), clip: left('#attach-files'), text: left('#message'), send: left('#composer .send'), chip: document.getElementById('bot-chip')!.getClientRects().length > 0 }
      })
      expect(layout.message).toBe(44)
      expect(layout.clip).toBeLessThan(layout.text)
      expect(layout.text).toBeLessThan(layout.send)
      expect(layout.chip).toBe(false)
      await page.context().close()
    })

    test(`at ${size} approval and question answers are 44px buttons, one per line`, async () => {
      const page = await shell(size)
      await page.evaluate(showChat, 'Shiki')
      await page.evaluate(() => {
        document.querySelector('#messages .msg-body')!.insertAdjacentHTML('beforeend', '<article class="chat-perm"><header class="chat-perm-head"><strong>Post to #shiki-dev in Slack</strong></header><footer class="chat-perm-actions"><button class="pill chat-primary">Post</button><button class="pill">Edit first</button><button class="text-button">Don’t post</button></footer></article><div class="question-card"><p class="question-text">Where should future notes go?</p><div class="question-choices"><button class="question-choice">#shiki-dev</button><button class="question-choice">#releases</button><button class="question-choice">Both channels</button></div><div class="question-other"><input class="question-input" placeholder="Something else…"><button class="pill question-send">Send</button></div></div>')
      })
      const buttons = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.chat-perm-actions button, .question-choice, .question-send')].map(button => { const box = button.getBoundingClientRect(); return { label: button.textContent, height: Math.round(box.height), top: Math.round(box.top) } }))
      for (const button of buttons) expect(button.height, button.label!).toBeGreaterThanOrEqual(44)
      const choices = buttons.filter(button => ['#shiki-dev', '#releases', 'Both channels'].includes(button.label!))
      expect(new Set(choices.map(choice => choice.top)).size).toBe(3)
      await page.context().close()
    })
  }

  test('at 951 the Sessions list is a 320px column beside the page with six tiles and no scrim', async () => {
    const page = await shell('951')
    const list = await page.evaluate(() => {
      const sidebar = document.getElementById('sidebar')!.getBoundingClientRect()
      return {
        left: Math.round(sidebar.left),
        width: Math.round(sidebar.width),
        canvas: Math.round(document.querySelector('.canvas')!.getBoundingClientRect().left),
        scrim: getComputedStyle(document.getElementById('sb-shell')!, '::after').content,
        tiles: [...document.querySelectorAll<HTMLElement>('.sb-destinations button')].filter(tile => tile.getClientRects().length > 0).map(tile => tile.textContent!.trim()),
        toolbar: [...document.querySelectorAll<HTMLElement>('.toolbar :is(#open-studio, #toggle-flow, #open-agents, #open-attention, #phone-sessions)')].filter(button => button.getClientRects().length > 0).map(button => button.id),
      }
    })
    expect(list).toEqual({ left: 0, width: 320, canvas: 320, scrim: 'none', tiles: ['Waiting on you', 'Queue', 'Flow', 'Agents', 'Studio', 'History'], toolbar: [] })
    expect(await page.evaluate(() => [document.querySelector('.sb-logo')!.checkVisibility(), document.querySelector('.sb-title')!.checkVisibility()])).toEqual([true, false])
    await page.context().close()
  })

  for (const size of PHONES) {
    test(`at ${size} the Sessions list starts closed, then slides in at min(86%, 340px) over a scrim with six tiles`, async () => {
      const page = await shell(size)
      expect(await page.evaluate(() => document.getElementById('sb-shell')!.classList.contains('collapsed'))).toBe(true)
      await page.evaluate(() => document.getElementById('sb-shell')!.classList.remove('collapsed'))
      const width = TOUCH[size]!.viewport!.width
      const drawer = await page.evaluate(() => ({
        width: Math.round(document.getElementById('sidebar')!.getBoundingClientRect().width),
        scrim: getComputedStyle(document.getElementById('sb-shell')!, '::after').content,
        dim: [getComputedStyle(document.getElementById('sb-shell')!, '::after').backgroundColor, getComputedStyle(document.getElementById('sb-shell')!, '::after').backdropFilter],
        tiles: [...document.querySelectorAll<HTMLElement>('.sb-destinations button')].filter(tile => tile.getClientRects().length > 0).length,
        foot: [...document.querySelectorAll<HTMLElement>('.sb-foot .sb-link')].filter(button => button.checkVisibility()).map(button => button.id),
      }))
      expect(drawer).toEqual({ width: Math.round(Math.min(width * 0.86, 340)), scrim: '""', dim: ['rgba(65, 72, 82, 0.14)', 'blur(2px)'], tiles: 6, foot: ['open-bots', 'open-connectors', 'open-marketplace', 'open-settings'] })
      const probes = await page.evaluate(hitAreas, '.sb-destinations button')
      for (const probe of probes) expect(probe.misses, probe.label).toEqual([])
      await page.context().close()
    })

    test(`at ${size} the open drawer is headed Sessions with its subtitle, then search, then a 44px close`, async () => {
      const page = await shell(size)
      await page.evaluate(() => document.getElementById('sb-shell')!.classList.remove('collapsed'))
      const head = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.sb-open .sb-top > *')]
        .filter(part => part.checkVisibility())
        .sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left)
        .map(part => part.matches('[data-sidebar-toggle]') ? `close:${[...part.querySelectorAll('svg')].filter(icon => icon.checkVisibility()).map(icon => icon.querySelector('use')!.getAttribute('href')).join()}` : part.id || part.innerText.trim().replace(/\s+/g, ' ')))
      expect(head).toEqual(['Sessions Bots, chats and terminals', 'search', 'close:#close-icon'])
      const probes = await page.evaluate(hitAreas, '.sb-open .sb-top :is(#search, [data-sidebar-toggle])')
      for (const probe of probes) expect(probe.misses, probe.label).toEqual([])
      await page.context().close()
    })

    test(`at ${size} the welcome logo is at most 240px wide`, async () => {
      const page = await shell(size)
      expect(await page.evaluate(() => Math.round(document.querySelector('#welcome-title img')!.getBoundingClientRect().width))).toBeLessThanOrEqual(240)
      await page.context().close()
    })
  }
})

const BASE_VALUES = {
  mouse700: { chatFont: '15px', headHeight: 68, sidebar: 700, message: '16px' },
  noTouch951: { chatFont: '16px', headHeight: 88, sidebar: 264, message: '16px' },
  touch1180: { chatFont: '16px', headHeight: 88, sidebar: 264, message: '16px' },
  touch1180short: { chatFont: '16px', headHeight: 88, sidebar: 340, message: '16px' },
  desktop1440: { chatFont: '16px', headHeight: 88, sidebar: 264, message: '16px' },
}
const DESKTOP_CASES: Record<keyof typeof BASE_VALUES, BrowserContextOptions> = {
  mouse700: { viewport: { width: 700, height: 900 } },
  noTouch951: { viewport: { width: 951, height: 600 } },
  touch1180: { viewport: { width: 1180, height: 820 }, hasTouch: true },
  touch1180short: { viewport: { width: 1180, height: 480 }, hasTouch: true },
  desktop1440: { viewport: { width: 1440, height: 900 } },
}

function measureLayout(): { mobile: boolean; chatFont: string; headHeight: number; sidebar: number; message: string } {
  for (const section of document.querySelectorAll<HTMLElement>('.stage > section')) section.hidden = true
  document.getElementById('conversation')!.hidden = false
  document.querySelector('.canvas')!.setAttribute('data-screen', 'conversation')
  const head = document.getElementById('chat-head')!
  head.hidden = false
  document.getElementById('chat-head-name')!.textContent = 'Shiki Maintainer'
  document.getElementById('chat-head-status')!.textContent = 'Answering'
  return {
    mobile: document.documentElement.classList.contains('mobile'),
    chatFont: getComputedStyle(document.querySelector('.conversation')!).fontSize,
    headHeight: Math.round(head.getBoundingClientRect().height),
    sidebar: Math.round(document.getElementById('sidebar')!.getBoundingClientRect().width),
    message: getComputedStyle(document.getElementById('message')!).fontSize,
  }
}

describe.skipIf(chromiumPath === undefined)('mobile redesign, stage 1, live app in Chromium', () => {
  let dir: string
  let server: ReturnType<Awaited<ReturnType<typeof createApp>>['listen']>
  let base: string
  let browser: Browser

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'mc-mobile-'))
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

  async function open(device: BrowserContextOptions, path = '/'): Promise<Page> {
    const page = await (await browser.newContext({ ...device, reducedMotion: 'reduce' })).newPage()
    await page.goto(base + path, { waitUntil: 'load' })
    await page.waitForTimeout(400)
    return page
  }

  async function frameIn(parent: BrowserContextOptions, width: number): Promise<{ page: Page; values: { mobile: boolean; chatFont: string; headHeight: number } }> {
    const page = await open(parent)
    await page.evaluate(([src, paneWidth]) => {
      const frame = Object.assign(document.createElement('iframe'), { src: String(src) })
      frame.style.cssText = `position:fixed;left:0;top:0;width:${paneWidth}px;height:560px;border:0;z-index:999`
      document.body.append(frame)
    }, [`${base}/?pane=1`, width] as const)
    await page.waitForTimeout(1500)
    const frame = page.frames().find(entry => entry.url().includes('pane=1'))!
    const { mobile, chatFont, headHeight } = await frame.evaluate(measureLayout)
    return { page, values: { mobile, chatFont, headHeight } }
  }

  for (const [name, device] of Object.entries(DESKTOP_CASES)) {
    test(`${name}: desktop and non-redesign layouts stay exactly as before`, async () => {
      const page = await open(device)
      const { mobile, ...values } = await page.evaluate(measureLayout)
      expect(mobile).toBe(false)
      expect(values).toEqual(BASE_VALUES[name as keyof typeof BASE_VALUES])
      await page.context().close()
    }, 30000)
  }

  test('a 640px split pane on a large touch screen keeps the desktop pane look', async () => {
    const { page, values } = await frameIn({ viewport: { width: 1180, height: 820 }, hasTouch: true }, 640)
    expect(values).toEqual({ mobile: false, chatFont: '15px', headHeight: 68 })
    await page.context().close()
  }, 30000)

  test('a 382px pane inside an open Duo gets the mobile layout from the device, not the pane', async () => {
    const { page, values } = await frameIn(TOUCH['951']!, 382)
    expect(values.mobile).toBe(true)
    await page.context().close()
  }, 30000)

  for (const size of ['382', '951']) {
    test(`at ${size} home has the top bar: Sessions on phones, New chat with the bot and its AI, History and ⋯`, async () => {
      const page = await open(TOUCH[size]!)
      await page.locator('#toolbar-sub:not(:empty)').waitFor()
      const bar = await page.evaluate(() => {
        const toolbar = document.querySelector<HTMLElement>('.toolbar')!
        const parts = [...toolbar.querySelectorAll<HTMLElement>(':scope > *')].filter(part => part.checkVisibility() && part.getBoundingClientRect().width > 0)
          .sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left)
          .map(part => part.id || part.className)
        return { parts, height: Math.round(toolbar.getBoundingClientRect().height), title: document.getElementById('toolbar-title')!.textContent, sub: document.getElementById('toolbar-sub')!.textContent }
      })
      expect(bar.parts).toEqual([...(size === '951' ? [] : ['phone-sessions']), 'toolbar-title', 'toolbar-history', 'screen-actions'])
      expect(bar.height).toBeLessThanOrEqual(48)
      expect([bar.title, bar.sub]).toEqual(['New chat', 'Shiki · Claude'])
      await page.click('#toolbar-history')
      await page.locator('#history:not([hidden])').waitFor()
      expect(await page.locator('#toolbar-history').isVisible()).toBe(false)
      await page.context().close()
    }, 30000)
  }

  test('at 951 the list header is one 48px row with the small logo, search and New chat, over tiles inset 10px', async () => {
    const page = await open(TOUCH['951']!)
    const head = await page.evaluate(() => {
      const top = document.querySelector<HTMLElement>('.sb-open .sb-top')!
      const parts = [...top.children].filter(part => part.checkVisibility() && part.getBoundingClientRect().width > 0).sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left)
      const tiles = document.querySelector('.sb-destinations')!.getBoundingClientRect()
      return { height: Math.round(top.getBoundingClientRect().height), parts: parts.map(part => part.id || part.className), logo: Math.round(document.querySelector('.sb-logo')!.getBoundingClientRect().height), tiles: [Math.round(tiles.left), Math.round(tiles.width)] }
    })
    expect(head).toEqual({ height: 48, parts: ['sb-logo', 'search', 'sb-icon sb-top-new'], logo: 26, tiles: [10, 300] })
    const probes = await page.evaluate(hitAreas, '.sb-open .sb-top :is(#search, .sb-top-new)')
    for (const probe of probes) expect(probe.misses, probe.label).toEqual([])
    await page.click('.sb-top-new')
    await page.locator('#welcome:not([hidden])').waitFor()
    await page.context().close()
  }, 30000)

  test('a narrow mouse window keeps its ⋯ popover, never a sheet', async () => {
    const page = await open(DESKTOP_CASES.mouse700)
    await page.keyboard.press('Escape')
    await page.click('#screen-actions')
    expect(await page.locator('.popover.row-menu.anchored').count()).toBe(1)
    expect(await page.locator('.touch-sheet').count()).toBe(0)
    await page.context().close()
  }, 30000)

  for (const size of ['390', '951']) {
    test(`at ${size} ⋯ opens a bottom sheet with a grab handle, a title and a 44px close button, and Escape returns focus`, async () => {
      const page = await open(TOUCH[size]!)
      await page.click('#screen-actions')
      const sheet = page.locator('dialog.touch-sheet[open]')
      await sheet.waitFor()
      const layout = await sheet.evaluate(dialog => {
        const box = dialog.getBoundingClientRect()
        const close = dialog.querySelector('.touch-sheet-close')!.getBoundingClientRect()
        return {
          bottom: Math.round(box.bottom), left: Math.round(box.left), width: Math.round(box.width),
          grab: dialog.querySelector('.touch-sheet-grab') !== null, title: dialog.querySelector('h2')!.textContent,
          close: [Math.round(close.width), Math.round(close.height)],
          rows: [...dialog.querySelectorAll<HTMLElement>('[role="menuitem"]')].map(row => ({ label: row.textContent!.trim(), height: Math.round(row.getBoundingClientRect().height) })),
          radius: getComputedStyle(dialog).borderTopLeftRadius,
        }
      })
      const viewport = TOUCH[size]!.viewport!
      expect(layout).toMatchObject({ bottom: viewport.height, grab: true, title: 'New chat', close: [44, 44], radius: '18px' })
      expect(layout.rows.map(row => row.label)).toEqual(['New terminal'])
      for (const row of layout.rows) expect(row.height).toBeGreaterThanOrEqual(48)
      if (size === '390') expect(layout).toMatchObject({ left: 0, width: 390 })
      await page.keyboard.press('Escape')
      await sheet.waitFor({ state: 'detached' })
      expect(await page.evaluate(() => document.activeElement?.id)).toBe('screen-actions')
      expect(await page.locator('#screen-actions').getAttribute('aria-expanded')).toBe('false')
      await page.context().close()
    }, 30000)
  }

  test('at 382 the AI chip opens a sheet of the bot’s AIs and a pick changes the chat’s AI', async () => {
    const page = await open(TOUCH['382']!)
    await page.evaluate(showChat, 'Shiki Maintainer')
    await page.click('#chat-ai-chip')
    const sheet = page.locator('dialog.touch-sheet[open]')
    await sheet.waitFor()
    expect(await page.locator('#chat-ai-chip img').getAttribute('src')).toBe('/providers/claude.svg')
    expect(await sheet.locator('h2').evaluate(heading => [heading.firstChild!.textContent, heading.querySelector('small')!.textContent])).toEqual(['AI for this chat', 'Shiki Maintainer can use 2'])
    const rows = await sheet.locator('[role="menuitemradio"]').evaluateAll(items => items.map(item => [item.querySelector('img')!.getAttribute('src'), item.querySelector('.ai-name')!.firstChild!.textContent, item.querySelector('.ai-detail')!.textContent, getComputedStyle(item, '::after').content]))
    expect(rows).toEqual([['/providers/claude.svg', 'Claude', 'Default · In use', '""'], ['/providers/codex.svg', 'Codex', 'Gets the conversation as text', '""']])
    expect(await sheet.locator('.touch-sheet-note').textContent()).toBe('Another Claude account carries on the same session. Other AIs get the conversation as text.')
    expect(await sheet.locator('[role="menuitemradio"][aria-checked="true"] .ai-name').evaluate(name => name.firstChild!.textContent)).toBe('Claude')
    await sheet.locator('[role="menuitemradio"]', { hasText: 'Codex' }).click()
    await sheet.waitFor({ state: 'detached' })
    expect(await page.locator('#chat-ai select').inputValue()).toBe('codex')
    expect(await page.locator('#chat-ai-chip span').textContent()).toBe('Codex')
    expect(await page.locator('#chat-ai-chip img').getAttribute('src')).toBe('/providers/codex.svg')
    await page.click('#chat-ai-chip')
    await sheet.waitFor()
    await page.keyboard.press('Escape')
    await sheet.waitFor({ state: 'detached' })
    expect(await page.evaluate(() => document.activeElement?.id)).toBe('chat-ai-chip')
    await page.context().close()
  }, 30000)

  test('at 382 the bot chip and the picker sheet footer are real 44px tap areas', async () => {
    const page = await open(TOUCH['382']!)
    await page.locator('#bot-chip[data-kind="bot"], #bot-chip[data-kind="pick"]').waitFor()
    const chip = await page.evaluate(hitAreas, '#bot-chip')
    expect(chip.length).toBe(1)
    for (const probe of chip) expect(probe.misses, probe.label).toEqual([])
    await page.click('#bot-chip')
    await page.locator('dialog.touch-sheet[open] .bot-foot').first().waitFor()
    const foot = await page.locator('dialog.touch-sheet[open] .bot-foot').evaluateAll(rows => rows.filter(row => row.checkVisibility()).map(row => Math.round(row.getBoundingClientRect().height)))
    expect(foot.length).toBeGreaterThan(0)
    for (const height of foot) expect(height).toBeGreaterThanOrEqual(44)
    await page.context().close()
  }, 30000)

  test('at 390 the bot chip opens the bot picker as a sheet, and Escape returns focus to the chip', async () => {
    const page = await open(TOUCH['390']!)
    await page.locator('#bot-chip[data-kind="bot"], #bot-chip[data-kind="pick"]').waitFor()
    await page.click('#bot-chip')
    const sheet = page.locator('dialog.touch-sheet[open]')
    await sheet.waitFor()
    expect(await sheet.locator('h2').textContent()).toBe('Start a chat with')
    expect(await sheet.locator('#bot-menu').isVisible()).toBe(true)
    expect(await sheet.evaluate(dialog => Math.round(dialog.getBoundingClientRect().width))).toBe(390)
    expect(await sheet.locator('#bot-list .bot-row').count()).toBeGreaterThan(0)
    await page.keyboard.press('Escape')
    await sheet.waitFor({ state: 'detached' })
    expect(await page.evaluate(() => [document.activeElement?.id, document.getElementById('bot-menu')!.closest('.composer-area') !== null])).toEqual(['bot-chip', true])
    await page.context().close()
  }, 30000)
})

const BASE_DRAWER = ['open-attention', 'show:queue', 'toggle-flow', 'open-agents', 'open-studio']
const BASE_CHAT_MENU = ['Export as Markdown', 'Delete chat']
const OUTSIDE_MOBILE: Record<string, BrowserContextOptions> = {
  mouse700: { viewport: { width: 700, height: 900 } },
  touch1180short: { viewport: { width: 1180, height: 480 }, hasTouch: true },
}

describe.skipIf(chromiumPath === undefined)('mobile redesign, stage 1, the drawer and chat ⋯ against the base', () => {
  let dir: string
  let server: ReturnType<Awaited<ReturnType<typeof createApp>>['listen']>
  let base: string
  let browser: Browser
  let chat: string
  let twoAiChat: string
  let groupChat: string

  const call = async (method: string, path: string, body?: unknown): Promise<Record<string, unknown>> => {
    const response = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
    return await response.json() as Record<string, unknown>
  }

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'mc-mobile-menu-'))
    Object.assign(process.env, { SKD_CONFIG_DIR: dir, SKD_FAKE_ENGINES: '1', SKD_FAKE_CHAT_BRIDGE: '1' })
    server = (await createApp()).listen({ hostname: '127.0.0.1', port: 0 })
    base = `http://127.0.0.1:${server.server?.port}`
    browser = await (await import('playwright')).chromium.launch({ headless: true, executablePath: chromiumPath })
    await call('PUT', '/api/chat/home', { path: join(import.meta.dir, '..') })
    const created = await call('POST', '/api/bots', { name: 'Moni bot', kind: 'general', presetId: null, description: 'Moni helps', engine: 'claude', model: null, allowedModels: [], instructions: '', starters: [], tools: { read: false, edit: false, web: false }, projects: [], roles: ['admin'], canAsk: [], limits: { maxRunMinutes: 10, answersPerDay: 100, generalAsks: 5 }, look: { kind: 'mochi', palette: 'mint' } })
    chat = (await call('POST', '/api/jobs', { purpose: 'chat', bot: (created.bot as { id: string }).id, engine: 'claude', prompt: 'Moni topic' })).id as string
    await call('POST', '/api/jobs', { purpose: 'chat', bot: (created.bot as { id: string }).id, engine: 'claude', prompt: 'Moni second topic' })
    const twoAi = await call('POST', '/api/bots', { name: 'Two AI bot', kind: 'general', presetId: null, description: 'Runs on two AIs', engine: 'claude', engines: ['claude', 'codex'], model: null, allowedModels: [], instructions: '', starters: [], tools: { read: true, edit: true, web: false }, projects: [], roles: ['admin'], canAsk: [], limits: { maxRunMinutes: 10, answersPerDay: 100, generalAsks: 5 }, look: { kind: 'mochi', palette: 'peach' } })
    twoAiChat = (await call('POST', '/api/jobs', { purpose: 'chat', bot: (twoAi.bot as { id: string }).id, engine: 'claude', prompt: 'Two AI topic' })).id as string
    const group = await call('POST', '/api/groups', { name: 'Phone group', bots: [(created.bot as { id: string }).id, (twoAi.bot as { id: string }).id] })
    groupChat = String((await call('POST', `/api/groups/${String(group.id)}/chats`, { message: 'hi all' })).chat)
    await new Promise(resolve => setTimeout(resolve, 1500))
  }, 60000)

  afterAll(async () => {
    await browser?.close()
    server?.stop()
    for (const name of ['SKD_CONFIG_DIR', 'SKD_FAKE_ENGINES', 'SKD_FAKE_CHAT_BRIDGE']) delete process.env[name]
    await rm(dir, { recursive: true, force: true })
  })

  async function rowsAt(device: BrowserContextOptions): Promise<{ drawer: string[]; menu: string[]; sheet: boolean; headButtons: string[]; sheetHead: { lead: boolean; subtitle: string | null }; chevrons: string[]; ring: boolean }> {
    const page = await (await browser.newContext({ ...device, reducedMotion: 'reduce' })).newPage()
    await page.goto(`${base}/?chat=${chat}`, { waitUntil: 'load' })
    await page.locator('#conversation:not([hidden])').waitFor()
    await page.waitForTimeout(600)
    const drawer = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.sb-destinations button:not([hidden])')].map(row => row.dataset.proxy ?? `show:${row.dataset.show}`))
    const headButtons = await page.evaluate(() => ['chat-pages'].filter(id => {
      const button = document.getElementById(id)
      if (button?.closest('#chat-head') == null) return false
      const wasHidden = button.hidden
      button.hidden = false
      const shown = button.checkVisibility()
      button.hidden = wasHidden
      return shown
    }))
    await page.locator(':is(#chat-head .chat-head-more, #screen-actions):visible').first().click()
    await page.locator('.popover.row-menu .row').first().waitFor()
    const menu = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.popover.row-menu .row')].map(row => [...row.childNodes].filter(node => !(node instanceof Element && node.classList.contains('row-count'))).map(node => node.textContent).join('').trim()))
    const sheet = await page.locator('dialog.touch-sheet[open]').count() === 1
    const sheetHead = await page.evaluate(() => ({ lead: document.querySelector('.touch-sheet-head > :first-child:not(h2) shiki-spirit') !== null, subtitle: document.querySelector('.touch-sheet-head h2 small')?.textContent ?? null }))
    const chevrons = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.popover.row-menu .row:has(.row-chev) > span')].map(label => label.textContent!.trim()))
    const ring = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.popover.row-menu .row')].find(row => row.textContent!.includes('Context used'))?.querySelector('svg circle.fill') != null)
    await page.context().close()
    return { drawer, menu, sheet, headButtons, sheetHead, chevrons, ring }
  }

  test('a 700px mouse window keeps the Pages button in the chat header', async () => {
    expect((await rowsAt(OUTSIDE_MOBILE.mouse700!)).headButtons).toEqual(['chat-pages'])
  }, 30000)

  for (const [name, device] of Object.entries(OUTSIDE_MOBILE)) {
    test(`${name}: the drawer rows and the chat ⋯ rows are exactly the base ones, in a popover`, async () => {
      expect(await rowsAt(device)).toMatchObject({ drawer: BASE_DRAWER, menu: BASE_CHAT_MENU, sheet: false })
    }, 30000)
  }

  for (const [name, device] of [['desktop1440', { viewport: { width: 1440, height: 900 } }], ['382', TOUCH['382']!]] as const) {
    test(`${name}: the chat shows exactly one AI control, and never asks for an empty provider logo`, async () => {
      const page = await (await browser.newContext({ ...device, reducedMotion: 'reduce' })).newPage()
      const logos: string[] = []
      page.on('request', request => { if (request.url().includes('/providers/')) logos.push(new URL(request.url()).pathname) })
      await page.goto(`${base}/?chat=${twoAiChat}`, { waitUntil: 'load' })
      await page.locator('#chat-ai select option').nth(1).waitFor({ state: 'attached' })
      await page.waitForTimeout(300)
      const shown = await page.evaluate(() => ['chat-ai', 'chat-ai-chip'].filter(id => document.getElementById(id)!.checkVisibility()))
      expect(shown).toEqual([name === '382' ? 'chat-ai-chip' : 'chat-ai'])
      expect(logos).not.toContain('/providers/.svg')
      await page.context().close()
    }, 30000)
  }

  const labelOf = async (id: string): Promise<string | undefined> => ((await call('GET', '/api/jobs')).jobs as Array<{ id: string; label?: string }>).find(job => job.id === id)?.label

  for (const kind of ['one-bot', 'group'] as const) {
    test(`at 382 Rename in the ${kind} chat ⋯ sheet edits this chat's name, and Escape keeps the old one`, async () => {
      const id = kind === 'group' ? groupChat : chat
      const page = await (await browser.newContext({ ...TOUCH['382']!, reducedMotion: 'reduce' })).newPage()
      await page.goto(`${base}/?chat=${id}`, { waitUntil: 'load' })
      await page.locator('#conversation:not([hidden])').waitFor()
      await page.waitForTimeout(600)
      const sheet = page.locator('dialog.touch-sheet[open]')
      const startRename = async (): Promise<Locator> => {
        await page.locator('#chat-head .chat-head-more').click()
        await sheet.locator('.row', { hasText: 'Rename' }).click()
        const input = sheet.locator('input[aria-label="Chat name"]')
        await input.waitFor()
        return input
      }
      const before = await labelOf(id)
      const cancelled = await startRename()
      expect(await sheet.locator('h2').evaluate(heading => heading.firstChild!.textContent)).toBe('Rename chat')
      expect(await cancelled.evaluate(input => [getComputedStyle(input).fontSize, input === document.activeElement])).toEqual(['16px', true])
      await cancelled.fill('Kept name')
      await page.keyboard.press('Escape')
      await sheet.waitFor({ state: 'detached' })
      expect(await labelOf(id)).toBe(before)
      const saved = await startRename()
      await saved.fill('Renamed on the phone')
      const patched = page.waitForResponse(response => response.request().method() === 'PATCH' && new URL(response.url()).pathname === `/api/jobs/${id}`)
      await sheet.locator('button[type="submit"]').click()
      expect((await patched).ok()).toBe(true)
      await sheet.waitFor({ state: 'detached' })
      expect(await labelOf(id)).toBe('Renamed on the phone')
      await page.context().close()
    }, 30000)
  }

  test('at 951 list rows are 50px and each section names its count at the right', async () => {
    const page = await (await browser.newContext({ ...TOUCH['951']!, reducedMotion: 'reduce' })).newPage()
    await page.goto(`${base}/`, { waitUntil: 'load' })
    await page.locator('.sb-list .sb-row').first().waitFor()
    const list = await page.evaluate(() => {
      const head = document.querySelector<HTMLElement>('.sb-list .sb-day')!
      const count = head.querySelector('span')!.getBoundingClientRect()
      return { row: Math.round(document.querySelector('.sb-list .sb-row')!.getBoundingClientRect().height), countAtRight: Math.round(head.getBoundingClientRect().right - count.right) <= 2, weight: getComputedStyle(head).fontWeight }
    })
    expect(list).toEqual({ row: 50, countAtRight: true, weight: '600' })
    await page.context().close()
  }, 30000)

  test('at 382 the recent bot pills on home are 44px tap targets', async () => {
    const page = await (await browser.newContext({ ...TOUCH['382']!, reducedMotion: 'reduce' })).newPage()
    await page.goto(`${base}/`, { waitUntil: 'load' })
    await page.locator('.recent-pill').first().waitFor()
    const heights = await page.locator('.recent-pill, .recent-all').evaluateAll(pills => pills.filter(pill => pill.checkVisibility()).map(pill => Math.round(pill.getBoundingClientRect().height)))
    expect(heights.length).toBeGreaterThan(0)
    for (const height of heights) expect(height).toBeGreaterThanOrEqual(44)
    await page.context().close()
  }, 30000)

  test('at 382 each row in Chats with the bot shows its ⋯ without hover, as a 44px tap area', async () => {
    const page = await (await browser.newContext({ ...TOUCH['382']!, reducedMotion: 'reduce' })).newPage()
    await page.goto(`${base}/?chat=${chat}`, { waitUntil: 'load' })
    await page.locator('#conversation:not([hidden])').waitFor()
    await page.waitForTimeout(600)
    await page.locator('#chat-head .chat-head-more').click()
    await page.locator('.touch-sheet .row', { hasText: 'Chats with Moni bot' }).click()
    const sheet = page.locator('dialog.touch-sheet[open]')
    await sheet.locator('.chats-more').first().waitFor()
    expect(await sheet.locator('.chats-more').evaluateAll(buttons => buttons.map(button => getComputedStyle(button).opacity))).not.toContain('0')
    const probes = await page.evaluate(hitAreas, 'dialog.touch-sheet[open] .chats-more')
    expect(probes.length).toBeGreaterThan(0)
    for (const probe of probes) expect(probe.misses, probe.label).toEqual([])
    await page.context().close()
  }, 30000)

  for (const [name, device] of [['desktop1440', { viewport: { width: 1440, height: 900 } }], ['951', TOUCH['951']!]] as const) {
    test(`${name}: another chat's actions ${name === '951' ? 'leave out' : 'keep'} Open beside`, async () => {
      const page = await (await browser.newContext({ ...device, reducedMotion: 'reduce' })).newPage()
      await page.goto(`${base}/?chat=${chat}`, { waitUntil: 'load' })
      await page.locator('#conversation:not([hidden])').waitFor()
      await page.waitForTimeout(600)
      if (name === '951') {
        await page.locator('#chat-head .chat-head-more').click()
        await page.locator('.touch-sheet .row', { hasText: 'Chats with Moni bot' }).click()
      } else await page.locator('#chat-chats').click()
      const other = page.locator('.chats-item:not([aria-current="true"])').first()
      await other.waitFor()
      await other.hover()
      await other.locator('.chats-more').click()
      const rows = await page.locator('.chats-item + .row-menu .row, .chats-menu ~ .row-menu .row, .bot-chats .row-menu .row').allTextContents()
      expect(rows.map(row => row.trim())).toEqual(name === '951' ? ['Rename', 'Export as Markdown', 'Delete chat'] : ['Open beside', 'Rename', 'Export as Markdown', 'Delete chat'])
      await page.context().close()
    }, 30000)
  }

  test('at 382 the tasks clock leaves the top bar and Tasks in this chat opens from ⋯ as a sheet', async () => {
    const page = await (await browser.newContext({ ...TOUCH['382']!, reducedMotion: 'reduce' })).newPage()
    await page.goto(`${base}/?chat=${chat}`, { waitUntil: 'load' })
    await page.locator('#conversation:not([hidden])').waitFor()
    await page.waitForTimeout(600)
    expect(await page.locator('#chat-head .chat-tasks-button').isVisible()).toBe(false)
    await page.locator('#chat-head .chat-head-more').click()
    await page.locator('.touch-sheet .row', { hasText: 'Tasks in this chat' }).click()
    const sheet = page.locator('dialog.touch-sheet[open]')
    await sheet.locator('.tk-pop').waitFor()
    expect(await sheet.locator('h2').textContent()).toBe('Tasks in this chat')
    await page.keyboard.press('Escape')
    await sheet.waitFor({ state: 'detached' })
    expect(await page.locator('.tk-pop').count()).toBe(0)
    await page.context().close()
  }, 30000)

  for (const size of ['382', '951']) {
    test(`at ${size} the drawer has the six tiles and the chat ⋯ sheet has the gallery's rows`, async () => {
      const rows = await rowsAt({ ...TOUCH[size]!, viewport: { width: Number(size), height: 600 } })
      expect(rows.drawer).toEqual([...BASE_DRAWER, 'search'])
      expect(rows.headButtons).toEqual([])
      expect(rows.sheetHead.lead).toBe(true)
      expect(rows.sheetHead.subtitle).toMatch(/^Started \d{1,2}:\d{2}(\s?[AP]M)? · \d+ messages?$/)
      expect(rows.chevrons).toEqual(['Chats with Moni bot', 'Tasks in this chat'])
      expect(rows.ring).toBe(true)
      expect(rows.sheet).toBe(true)
      expect(rows.menu).toEqual(['Chats with Moni bot', 'Tasks in this chat', 'Rename', 'Export as Markdown', 'Context used', 'Delete chat'])
    }, 30000)
  }
})

describe.skipIf(chromiumPath === undefined)('mobile redesign, stage 1, a group chat while a bot answers', () => {
  let dir: string
  let server: ReturnType<Awaited<ReturnType<typeof createApp>>['listen']>
  let base: string
  let browser: Browser
  let groupChat: string

  const call = async (method: string, path: string, body?: unknown): Promise<Record<string, unknown>> => {
    const response = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
    return await response.json() as Record<string, unknown>
  }
  const bot = async (name: string, palette: string): Promise<string> => ((await call('POST', '/api/bots', { name, kind: 'general', presetId: null, description: `${name} helps`, engine: 'claude', model: null, allowedModels: [], instructions: '', starters: [], tools: { read: false, edit: false, web: false }, projects: [], roles: ['admin'], canAsk: [], limits: { maxRunMinutes: 10, answersPerDay: 100, generalAsks: 5 }, look: { kind: 'mochi', palette } })).bot as { id: string }).id

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'mc-mobile-group-'))
    Object.assign(process.env, { SKD_CONFIG_DIR: dir, SKD_FAKE_ENGINES: '1', SKD_FAKE_CHAT_BRIDGE: '1' })
    server = (await createApp()).listen({ hostname: '127.0.0.1', port: 0 })
    base = `http://127.0.0.1:${server.server?.port}`
    browser = await (await import('playwright')).chromium.launch({ headless: true, executablePath: chromiumPath })
    await call('PUT', '/api/chat/home', { path: join(import.meta.dir, '..') })
    const group = await call('POST', '/api/groups', { name: 'Repo crew with a long group name', bots: [await bot('Shiki Maintainer', 'peach'), await bot('Moni Maintainer', 'mint')] })
    groupChat = String((await call('POST', `/api/groups/${String(group.id)}/chats`, { message: 'what broke? fixture:hold' })).chat)
  }, 60000)

  afterAll(async () => {
    await browser?.close()
    server?.stop()
    for (const name of ['SKD_CONFIG_DIR', 'SKD_FAKE_ENGINES', 'SKD_FAKE_CHAT_BRIDGE']) delete process.env[name]
    await rm(dir, { recursive: true, force: true })
  })

  for (const size of ['382', '951']) {
    test(`at ${size} the group top bar is one 48px row: small faces, then the name over who is answering`, async () => {
      const page = await (await browser.newContext({ ...TOUCH[size]!, reducedMotion: 'reduce' })).newPage()
      await page.goto(`${base}/?chat=${groupChat}`, { waitUntil: 'load' })
      await page.locator('#chat-head[data-group]:not([hidden])').waitFor()
      await page.locator('#chat-head-status', { hasText: 'answering' }).waitFor({ timeout: 10000 })
      const head = await page.evaluate(() => {
        const bar = document.getElementById('chat-head')!.getBoundingClientRect()
        const name = document.getElementById('chat-head-name')!.getBoundingClientRect()
        const faces = [...document.querySelectorAll<HTMLElement>('#chat-head-tile .cast-face')].map(face => face.getBoundingClientRect())
        return {
          height: Math.round(bar.height), nameInside: name.top >= bar.top && name.bottom <= bar.bottom,
          faces: faces.map(face => Math.round(face.width)), overlap: faces.length > 1 && faces[1]!.left < faces[0]!.right,
          facesBeforeName: faces.every(face => face.right <= name.left), bigCast: document.getElementById('chat-cast')!.checkVisibility(),
          status: document.getElementById('chat-head-status')!.textContent,
        }
      })
      expect(head).toEqual({ height: 48, nameInside: true, faces: [24, 24], overlap: true, facesBeforeName: true, bigCast: false, status: 'Shiki Maintainer is answering…' })
      await page.context().close()
    }, 30000)
  }

  test('leaving the open Duo for a desktop-sized window puts the desktop group header back', async () => {
    const page = await (await browser.newContext({ ...TOUCH['951']!, reducedMotion: 'reduce' })).newPage()
    await page.goto(`${base}/?chat=${groupChat}`, { waitUntil: 'load' })
    await page.locator('#chat-head-tile .cast-face').first().waitFor()
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.locator('#chat-head-tile .cast-face').first().waitFor({ state: 'detached' })
    expect(await page.locator('#chat-head-status').textContent()).toBe('Group · 2 bots · you')
    expect(await page.locator('#chat-cast').isVisible()).toBe(true)
    await page.context().close()
  }, 30000)

  test('at 382 @ in the composer rises as a sheet of the group’s bots with 48px rows', async () => {
    const page = await (await browser.newContext({ ...TOUCH['382']!, reducedMotion: 'reduce' })).newPage()
    await page.goto(`${base}/?chat=${groupChat}`, { waitUntil: 'load' })
    await page.locator('#chat-head[data-group]:not([hidden])').waitFor()
    await page.locator('#message').fill('@')
    const menu = page.locator('.mention-menu:not([hidden])')
    await menu.waitFor()
    const sheet = await menu.evaluate(element => {
      const box = element.getBoundingClientRect()
      const composer = element.closest('.composer')!.getBoundingClientRect()
      const rows = [...element.querySelectorAll<HTMLElement>('.row')].filter(row => row.querySelector('.mention-name') !== null)
      return {
        spansComposer: Math.round(box.left) <= Math.round(composer.left) && Math.round(box.right) >= Math.round(composer.right),
        radius: getComputedStyle(element).borderTopLeftRadius, grab: getComputedStyle(element, '::before').content,
        names: rows.map(row => row.querySelector('.mention-name')!.textContent), heights: rows.map(row => Math.round(row.getBoundingClientRect().height)),
      }
    })
    expect(sheet).toMatchObject({ spansComposer: true, radius: '18px', grab: '""' })
    expect(sheet.names).toEqual(expect.arrayContaining(['Shiki Maintainer', 'Moni Maintainer']))
    for (const height of sheet.heights) expect(height).toBeGreaterThanOrEqual(48)
    await page.locator('.mention-menu .row', { hasText: 'Moni Maintainer' }).click()
    expect(await page.locator('#message').inputValue()).toBe('@Moni Maintainer ')
    await page.context().close()
  }, 30000)
})
