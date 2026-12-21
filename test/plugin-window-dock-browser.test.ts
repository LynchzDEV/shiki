import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import type { Browser, BrowserContextOptions, Page } from 'playwright'

import { createApp } from '../server/index'

const chromiumPath = process.env.CHROMIUM_PATH ?? (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined)
const PHONE: BrowserContextOptions = { viewport: { width: 669, height: 951 }, hasTouch: true, isMobile: true }
const DUO_OPEN: BrowserContextOptions = { viewport: { width: 951, height: 669 }, hasTouch: true }

type Rect = { top: number; bottom: number; left: number; right: number }
type Keyboard = { height: number; offsetTop: number } | null
type Opened = { window: { readonly open: boolean; toggle(button: HTMLElement): void; close(): void }; button: HTMLElement }
declare global { interface Window { fakeKeyboard: Keyboard; openComputer(): void; openNotes(): void; computer: Opened; notes: Opened } }

function fakeVisualViewport(): void {
  window.fakeKeyboard = null
  for (const key of ['height', 'offsetTop'] as const) {
    const real = Object.getOwnPropertyDescriptor(VisualViewport.prototype, key)!
    Object.defineProperty(VisualViewport.prototype, key, { configurable: true, get() { return window.fakeKeyboard?.[key] ?? real.get!.call(this) } })
  }
}

function openLongConversation(): void {
  document.querySelector<HTMLElement>('.canvas')!.dataset.screen = 'conversation'
  for (const section of document.querySelectorAll<HTMLElement>('.stage > section')) section.hidden = section.id !== 'conversation'
  document.querySelector<HTMLElement>('.chat-head')!.hidden = false
  const template = (document.getElementById('assistant-row') as HTMLTemplateElement).content.firstElementChild!
  document.getElementById('messages')!.replaceChildren(...Array.from({ length: 40 }, (_, index) => {
    const row = template.cloneNode(true) as HTMLElement
    row.querySelector('.msg-body')!.textContent = `Message ${index}: the bot reports what it did on the computer.`
    return row
  }))
}

function coveredMessages(): string[] {
  const window = document.querySelector('.plugin-window')!.getBoundingClientRect()
  const stage = document.querySelector('.stage')!.getBoundingClientRect()
  const covered: string[] = []
  for (const body of document.querySelectorAll<HTMLElement>('#messages .msg-body')) {
    const box = body.getBoundingClientRect()
    const top = Math.max(box.top, stage.top)
    const bottom = Math.min(box.bottom, stage.bottom)
    const overlaps = bottom > top && bottom > window.top && top < window.bottom && box.right > window.left && box.left < window.right
    if (overlaps) covered.push(body.textContent ?? '')
  }
  return covered
}

const rectOf = (selector: string): Rect => {
  const { top, bottom, left, right } = document.querySelector(selector)!.getBoundingClientRect()
  return { top: Math.round(top), bottom: Math.round(bottom), left: Math.round(left), right: Math.round(right) }
}

describe.skipIf(chromiumPath === undefined)('the computer window docks under the chat header on touch layouts', () => {
  let dir: string
  let server: ReturnType<Awaited<ReturnType<typeof createApp>>['listen']>
  let base: string
  let browser: Browser
  let windowScript: string

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'mc-pw-dock-'))
    process.env.SKD_CONFIG_DIR = dir
    server = (await createApp()).listen({ hostname: '127.0.0.1', port: 0 })
    base = `http://127.0.0.1:${server.server?.port}`
    browser = await (await import('playwright')).chromium.launch({ headless: true, executablePath: chromiumPath })
    const entry = join(dir, 'open-computer.ts')
    await writeFile(entry, `import { createPluginWindow } from ${JSON.stringify(join(import.meta.dir, '../client/plugins/plugin-window.ts'))}
const installed = { id: 'computer', name: 'Computer', version: '1', description: '', runtime: 'isolated', source: { repo: 'file:///computer', ref: 'v1' }, commit: 'abc', permissions: {} }
window.openComputer = () => {
  const button = Object.assign(document.createElement('button'), { id: 'computer-button', textContent: 'C' })
  document.querySelector('#chat-head .chat-head-more').before(button)
  const pluginWindow = createPluginWindow(installed, () => {}, () => {})
  document.querySelector('.pw-tools').append(Object.assign(document.createElement('button'), { className: 'pw-btn', id: 'give-back', textContent: 'Give back' }))
  pluginWindow.toggle(button)
  window.computer = { window: pluginWindow, button }
}
window.openNotes = () => {
  const button = Object.assign(document.createElement('button'), { id: 'notes-button', textContent: 'N' })
  document.querySelector('#chat-head .chat-head-more').before(button)
  const pluginWindow = createPluginWindow({ ...installed, id: 'notes', name: 'Notes' }, () => {}, () => {})
  pluginWindow.toggle(button)
  window.notes = { window: pluginWindow, button }
}
`)
    const built = await Bun.build({ entrypoints: [entry], target: 'browser', format: 'esm' })
    windowScript = await built.outputs[0]!.text()
  })

  afterAll(async () => {
    await browser?.close()
    server?.stop()
    delete process.env.SKD_CONFIG_DIR
    await rm(dir, { recursive: true, force: true })
  })

  async function open(device: BrowserContextOptions): Promise<Page> {
    const page = await (await browser.newContext(device)).newPage()
    await page.addInitScript(fakeVisualViewport)
    await page.goto(base, { waitUntil: 'load' })
    await page.evaluate(() => dispatchEvent(new CustomEvent('quiet:sidebar-open', { detail: false })))
    await page.evaluate(openLongConversation)
    await page.addScriptTag({ type: 'module', content: windowScript })
    await page.waitForFunction(() => typeof window.openComputer === 'function')
    await page.evaluate(() => window.openComputer())
    await page.waitForFunction(() => document.querySelector('.plugin-window')?.hasAttribute('data-docked') === true)
    return page
  }

  const clickable = (page: Page, selector: string): Promise<boolean> => page.evaluate((target) => {
    const box = document.querySelector(target)!.getBoundingClientRect()
    return document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)?.closest(target) !== null
  }, selector)

  for (const [name, device] of [['669x951', PHONE], ['951x669', DUO_OPEN]] as const) {
    test(`at ${name} it never covers the messages, makes room for the keyboard (in landscape down to its controls row), and closes cleanly`, async () => {
      const page = await open(device)
      expect(await page.evaluate(() => document.querySelector<HTMLElement>('.plugin-window')!.dataset.docked)).toBe('screen')
      for (const spot of ['top', 'middle', 'bottom'] as const) {
        await page.evaluate((where) => {
          const stage = document.querySelector('.stage')!
          stage.scrollTop = where === 'top' ? 0 : where === 'middle' ? (stage.scrollHeight - stage.clientHeight) / 2 : stage.scrollHeight
        }, spot)
        expect(await page.evaluate(coveredMessages), `${name} scrolled to ${spot}: ${JSON.stringify(await page.evaluate(() => ['.plugin-window', '#pw-dock', '.stage', '#chat-head'].map(s => { const r = document.querySelector(s)!.getBoundingClientRect(); return [s, Math.round(r.top), Math.round(r.bottom)] })))}`).toEqual([])
      }
      const windowBox = await page.evaluate(rectOf, '.plugin-window')
      const dock = await page.evaluate(rectOf, '#pw-dock')
      expect(windowBox.top).toBe(dock.top)
      expect(windowBox.bottom).toBeLessThanOrEqual(dock.bottom)

      const height = device.viewport!.height - 330
      await page.evaluate((keyboard) => {
        window.fakeKeyboard = keyboard
        window.visualViewport!.dispatchEvent(new Event('resize'))
      }, { height, offsetTop: 0 })
      await page.locator('#message').focus()
      await page.keyboard.type('first line\nsecond line\nthird line')
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
      expect(await page.evaluate(() => document.querySelector<HTMLElement>('.plugin-window')!.dataset.docked)).toBe(name === '951x669' ? 'controls' : 'screen')
      expect(await page.evaluate(coveredMessages)).toEqual([])
      const layout = await page.evaluate(() => {
        const rect = (selector: string) => {
          const { top, bottom } = document.querySelector(selector)!.getBoundingClientRect()
          return { top: Math.round(top), bottom: Math.round(bottom) }
        }
        const box = document.getElementById('message') as HTMLTextAreaElement
        return {
          head: rect('#chat-head'), dock: rect('#pw-dock'), stage: rect('.stage'), composer: rect('#composer'), window: rect('.plugin-window'),
          caretVisible: box.scrollTop + box.clientHeight >= box.scrollHeight - parseFloat(getComputedStyle(box).lineHeight),
        }
      })
      expect(layout.head.bottom, JSON.stringify(layout)).toBeLessThanOrEqual(layout.dock.top)
      expect(layout.dock.bottom).toBeLessThanOrEqual(layout.stage.top)
      expect(layout.stage.bottom).toBeLessThanOrEqual(layout.composer.top)
      expect(layout.composer.bottom, JSON.stringify(layout)).toBeLessThanOrEqual(height)
      expect(layout.window.bottom).toBeLessThanOrEqual(Math.max(layout.dock.bottom, layout.head.bottom))
      expect(layout.caretVisible).toBe(true)
      expect(await clickable(page, '#give-back')).toBe(true)
      expect(await clickable(page, '.pw-close')).toBe(true)

      await page.evaluate(() => {
        window.fakeKeyboard = null
        window.visualViewport!.dispatchEvent(new Event('resize'))
      })
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
      const reopened = await page.evaluate(() => ({ mode: document.querySelector<HTMLElement>('.plugin-window')!.dataset.docked, stage: document.querySelector('.stage')!.getBoundingClientRect().height }))
      expect(reopened.mode).toBe('screen')
      await page.locator('.pw-close').click()
      const closed = await page.evaluate(() => ({ dockHidden: document.getElementById('pw-dock')!.hidden, stage: document.querySelector('.stage')!.getBoundingClientRect().height }))
      expect(closed.dockHidden).toBe(true)
      expect(closed.stage).toBeGreaterThan(reopened.stage)
      await page.context().close()
    })
  }

  test('only one window docks at a time: opening a second closes the first, and closing either gives the space back', async () => {
    const page = await open(PHONE)
    const state = () => page.evaluate(() => ({
      computer: window.computer.window.open,
      notes: window.notes?.window.open ?? false,
      dockHidden: document.getElementById('pw-dock')!.hidden,
      shownWindows: document.querySelectorAll('.plugin-window:not([hidden])').length,
    }))
    await page.evaluate(() => window.openNotes())
    expect(await state()).toEqual({ computer: false, notes: true, dockHidden: false, shownWindows: 1 })
    expect(await page.evaluate(coveredMessages)).toEqual([])

    await page.evaluate(() => window.notes.window.close())
    expect(await state()).toEqual({ computer: false, notes: false, dockHidden: true, shownWindows: 0 })

    await page.evaluate(() => window.computer.window.toggle(window.computer.button))
    await page.evaluate(() => window.notes.window.toggle(window.notes.button))
    await page.evaluate(() => window.computer.window.toggle(window.computer.button))
    expect(await state()).toEqual({ computer: true, notes: false, dockHidden: false, shownWindows: 1 })
    expect(await page.evaluate(coveredMessages)).toEqual([])
    await page.evaluate(() => window.computer.window.close())
    expect(await state()).toEqual({ computer: false, notes: false, dockHidden: true, shownWindows: 0 })
    await page.context().close()
  })

  test('turning the open duo into a desktop-sized window floats it under its button again, as on desktop today', async () => {
    const page = await open(DUO_OPEN)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.waitForFunction(() => !document.querySelector('.plugin-window')!.hasAttribute('data-docked'))
    const placed = await page.evaluate(() => {
      const frame = document.querySelector<HTMLElement>('.plugin-window')!.getBoundingClientRect()
      const button = document.getElementById('computer-button')!.getBoundingClientRect()
      const head = document.getElementById('chat-head')!.getBoundingClientRect()
      return { dockHidden: document.getElementById('pw-dock')!.hidden, width: Math.round(frame.width), right: Math.round(frame.right), top: Math.round(frame.top), expectedRight: Math.round(button.right), expectedTop: Math.round(head.bottom + 14) }
    })
    expect(placed).toEqual({ dockHidden: true, width: 460, right: placed.expectedRight, top: placed.expectedTop, expectedRight: placed.expectedRight, expectedTop: placed.expectedTop })
    await page.context().close()
  })
})
