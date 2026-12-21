import { existsSync, readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import type { Browser, BrowserContextOptions } from 'playwright'

import { createApp } from '../server/index'
import { ShellPage, type Viewer } from '../server/views/shell'

const chromiumPath = process.env.CHROMIUM_PATH ?? (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined)
const CSS = readFileSync(join(import.meta.dir, '..', 'public', 'quiet.css'), 'utf8')
const AIKO: Viewer = { teamMode: true, role: 'admin', user: { id: 'u-1', name: 'Aiko Sato', email: 'aiko@kumo.co' }, terminal: true, listen: '127.0.0.1:7777' }
const staticShell = ShellPage({ workspaceDir: '/work', viewer: AIKO })
  .replace('<link rel="stylesheet" href="/quiet.css">', () => `<style>${CSS}</style>`)
  .replace(/<script\b[^>]*src=[^>]*><\/script>/g, '')

const device = (width: number, height: number): BrowserContextOptions =>
  width < 900 ? { viewport: { width, height }, hasTouch: true, isMobile: true } : { viewport: { width, height }, hasTouch: true }

type Hidden = { label: string; top: number; bottom: number; shownTop: number; shownBottom: number }

function fillSidebar(): void {
  document.getElementById('sb-shell')!.classList.remove('collapsed')
  const row = (name: string): string => `<a class="sb-row" href="#"><span class="sb-name">${name}</span></a>`
  document.getElementById('sidebar-list')!.innerHTML = [
    '<p class="sb-day">Plugins</p>',
    row('Computer'),
    '<p class="sb-day">Bots</p>',
    ...Array.from({ length: 30 }, (_, index) => row(index === 3 ? 'Moni x Ingfah' : `Bot ${index}`)),
  ].join('')
}

function rowsCutOff(): { hidden: Hidden[]; fullRows: number } {
  const list = document.getElementById('sidebar-list')!
  const panel = document.getElementById('sidebar')!.getBoundingClientRect()
  const foot = document.querySelector('.sb-foot')!.getBoundingClientRect()
  const hidden: Hidden[] = []
  for (const item of list.querySelectorAll<HTMLElement>('.sb-day, .sb-row')) {
    item.scrollIntoView({ block: 'nearest' })
    const shown = list.getBoundingClientRect()
    const shownTop = Math.max(shown.top, panel.top, 0)
    const shownBottom = Math.min(shown.bottom, panel.bottom, innerHeight)
    const box = item.getBoundingClientRect()
    const coveredByFoot = box.bottom > foot.top + 0.5 && box.top < foot.bottom
    if (box.top < shownTop - 0.5 || box.bottom > shownBottom + 0.5 || coveredByFoot) {
      hidden.push({ label: item.textContent ?? '', top: Math.round(box.top), bottom: Math.round(box.bottom), shownTop: Math.round(shownTop), shownBottom: Math.round(shownBottom) })
    }
  }
  const rowHeight = list.querySelector('.sb-row')!.getBoundingClientRect().height
  return { hidden, fullRows: Math.floor(list.clientHeight / rowHeight) }
}

describe.skipIf(chromiumPath === undefined)('every sidebar row can be shown whole', () => {
  let browser: Browser

  beforeAll(async () => { browser = await (await import('playwright')).chromium.launch({ headless: true, executablePath: chromiumPath }) })
  afterAll(async () => { await browser?.close() })

  for (const [width, height] of [[669, 951], [669, 740], [951, 669], [951, 501], [951, 500], [951, 470]] as const) {
    test(`at ${width}x${height} the Plugins and Bots headings and all 31 rows scroll fully into view above the bottom buttons`, async () => {
      const context = await browser.newContext(device(width, height))
      const page = await context.newPage()
      await page.setContent(staticShell)
      await page.evaluate(fillSidebar)
      const result = await page.evaluate(rowsCutOff)
      expect(result.hidden).toEqual([])
      expect(result.fullRows).toBeGreaterThanOrEqual(4)
      await context.close()
    })
  }
})

describe.skipIf(chromiumPath === undefined)('a short open duo keeps the sidebar beside the chat', () => {
  let dir: string
  let server: ReturnType<Awaited<ReturnType<typeof createApp>>['listen']>
  let base: string
  let browser: Browser

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'mc-sidebar-rows-'))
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

  test('turning the open duo to portrait and back while writing keeps the draft focused and never opens the sidebar over it', async () => {
    const context = await browser.newContext(device(951, 669))
    const page = await context.newPage()
    await page.goto(base, { waitUntil: 'load' })
    await page.locator('#message').click()
    await page.keyboard.type('half-written order note')
    const state = () => page.evaluate(() => ({
      inert: document.querySelector('.canvas')!.hasAttribute('inert'),
      collapsed: document.getElementById('sb-shell')!.classList.contains('collapsed'),
      focused: document.activeElement?.id ?? null,
      draft: (document.getElementById('message') as HTMLTextAreaElement).value,
    }))

    await page.setViewportSize({ width: 669, height: 951 })
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
    expect(await state()).toEqual({ inert: false, collapsed: true, focused: 'message', draft: 'half-written order note' })

    await page.setViewportSize({ width: 951, height: 669 })
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
    const back = await state()
    expect({ inert: back.inert, focused: back.focused, draft: back.draft }).toEqual({ inert: false, focused: 'message', draft: 'half-written order note' })
    expect(await page.evaluate(() => Math.round(document.getElementById('sidebar')!.getBoundingClientRect().width))).toBe(320)
    await context.close()
  })

  for (const height of [500, 470]) {
    test(`at 951x${height} the chat is usable, there is no scrim and picking a bot row keeps the sidebar open`, async () => {
      const context = await browser.newContext(device(951, height))
      const page = await context.newPage()
      await page.goto(base, { waitUntil: 'load' })
      await page.evaluate(() => dispatchEvent(new CustomEvent('quiet:sidebar-open', { detail: true })))
      const before = await page.evaluate(() => ({
        inert: document.querySelector('.canvas')!.hasAttribute('inert'),
        scrim: getComputedStyle(document.getElementById('sb-shell')!, '::after').content,
        sidebarRight: Math.round(document.getElementById('sidebar')!.getBoundingClientRect().right),
        canvasLeft: Math.round(document.querySelector('.canvas')!.getBoundingClientRect().left),
      }))
      expect(before).toEqual({ inert: false, scrim: 'none', sidebarRight: 320, canvasLeft: 320 })

      await page.locator('#message').click()
      expect(await page.evaluate(() => document.activeElement?.id)).toBe('message')

      await page.evaluate(() => { document.getElementById('sidebar-list')!.insertAdjacentHTML('afterbegin', '<a class="sb-row" id="picked-row" href="#">Moni x Ingfah</a>') })
      await page.locator('#picked-row').click()
      expect(await page.evaluate(() => [document.getElementById('sb-shell')!.classList.contains('collapsed'), Math.round(document.getElementById('sidebar')!.getBoundingClientRect().width)])).toEqual([false, 320])
      await context.close()
    })
  }
})
