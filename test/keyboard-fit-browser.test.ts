import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import type { Browser, BrowserContextOptions, Page } from 'playwright'

import { createApp } from '../server/index'

const chromiumPath = process.env.CHROMIUM_PATH ?? (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined)
const PHONE: BrowserContextOptions = { viewport: { width: 669, height: 951 }, hasTouch: true, isMobile: true }
const DUO_OPEN: BrowserContextOptions = { viewport: { width: 951, height: 669 }, hasTouch: true }
const DESKTOP: BrowserContextOptions = { viewport: { width: 1440, height: 900 } }

type Fit = { canvasTop: number; canvasBottom: number; boxTop: number; boxBottom: number; scrollCalls: number }
type Keyboard = { height: number; offsetTop: number } | null

declare global { interface Window { fakeKeyboard: Keyboard; scrollCalls: number } }

function fakeVisualViewport(): void {
  window.fakeKeyboard = null
  window.scrollCalls = 0
  const realScrollTo = window.scrollTo.bind(window) as (...args: unknown[]) => void
  window.scrollTo = ((...args: unknown[]) => { window.scrollCalls += 1; realScrollTo(...args) }) as typeof window.scrollTo
  for (const key of ['height', 'offsetTop'] as const) {
    const real = Object.getOwnPropertyDescriptor(VisualViewport.prototype, key)!
    Object.defineProperty(VisualViewport.prototype, key, { configurable: true, get() { return window.fakeKeyboard?.[key] ?? real.get!.call(this) } })
  }
}

function openConversation(): void {
  document.querySelector<HTMLElement>('.canvas')!.dataset.screen = 'conversation'
  for (const section of document.querySelectorAll<HTMLElement>('.stage > section')) section.hidden = section.id !== 'conversation'
  document.querySelector<HTMLElement>('.chat-head')!.hidden = false
}

function showKeyboard([keyboard, event]: readonly [Keyboard, 'resize' | 'scroll']): Fit {
  window.fakeKeyboard = keyboard
  window.visualViewport!.dispatchEvent(new Event(event))
  const canvas = document.querySelector('.canvas')!.getBoundingClientRect()
  const box = document.getElementById('message')!.getBoundingClientRect()
  return { canvasTop: Math.round(canvas.top), canvasBottom: Math.round(canvas.bottom), boxTop: Math.round(box.top), boxBottom: Math.round(box.bottom), scrollCalls: window.scrollCalls }
}

describe.skipIf(chromiumPath === undefined)('the page fits above the on-screen keyboard', () => {
  let dir: string
  let server: ReturnType<Awaited<ReturnType<typeof createApp>>['listen']>
  let base: string
  let browser: Browser

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'mc-keyboard-'))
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

  async function open(device: BrowserContextOptions, screen: 'home' | 'chat'): Promise<Page> {
    const page = await (await browser.newContext(device)).newPage()
    await page.addInitScript(fakeVisualViewport)
    await page.goto(base, { waitUntil: 'load' })
    await page.waitForFunction(() => document.querySelector('#sidebar-list') !== null && document.readyState === 'complete')
    await page.evaluate(() => dispatchEvent(new CustomEvent('quiet:sidebar-open', { detail: false })))
    if (screen === 'chat') await page.evaluate(openConversation)
    await page.locator('#message').focus()
    return page
  }

  for (const [name, device] of [['669x951', PHONE], ['951x669', DUO_OPEN]] as const) {
    for (const screen of ['home', 'chat'] as const) {
      test(`at ${name} on ${screen}, the composer stays in the visible area above the keyboard and the page is never scrolled back`, async () => {
        const page = await open(device, screen)
        await page.waitForFunction(() => document.documentElement.style.getPropertyValue('--vvh') !== '')
        const full = device.viewport!.height
        const height = full - 330
        for (let round = 0; round < 5; round++) {
          const fit = await page.evaluate(showKeyboard, [{ height, offsetTop: 0 }, 'resize'] as const)
          expect(fit).toMatchObject({ canvasTop: 0, canvasBottom: height, scrollCalls: 0 })
          expect(fit.boxBottom).toBeLessThanOrEqual(height)
        }
        for (let round = 0; round < 5; round++) {
          const offsetTop = round % 2 === 0 ? 300 : 0
          const fit = await page.evaluate(showKeyboard, [{ height, offsetTop }, 'scroll'] as const)
          expect(fit).toMatchObject({ canvasTop: offsetTop, canvasBottom: offsetTop + height, scrollCalls: 0 })
          expect(fit.boxTop).toBeGreaterThanOrEqual(offsetTop)
          expect(fit.boxBottom).toBeLessThanOrEqual(offsetTop + height)
        }

        await page.keyboard.type(Array.from({ length: 10 }, (_, line) => `line ${line + 1}`).join('\n'))
        const typed = await page.evaluate(() => {
          const box = document.getElementById('message') as HTMLTextAreaElement
          const line = parseFloat(getComputedStyle(box).lineHeight)
          return { lines: box.value.split('\n').length, caretVisible: box.scrollTop + box.clientHeight >= box.scrollHeight - line, scrollCalls: window.scrollCalls }
        })
        expect(typed).toEqual({ lines: 10, caretVisible: true, scrollCalls: 0 })
        const afterTyping = await page.evaluate(showKeyboard, [{ height, offsetTop: 0 }, 'resize'] as const)
        expect(afterTyping.boxBottom).toBeLessThanOrEqual(height)

        const closed = await page.evaluate(showKeyboard, [null, 'resize'] as const)
        expect(closed).toMatchObject({ canvasTop: 0, canvasBottom: full, scrollCalls: 0 })
        await page.context().close()
      })
    }
  }

  for (const visible of [339, 280]) {
    test(`at 951x669 with ${visible}px visible, the session summary showing and a ten-line draft, the whole composer and its caret stay above the keyboard`, async () => {
      const page = await open(DUO_OPEN, 'chat')
      await page.evaluate(() => {
        const area = document.querySelector('.composer-area')!
        const strip = area.querySelector<HTMLElement>(':scope > .oc-line') ?? area.insertBefore(Object.assign(document.createElement('div'), { className: 'oc-line' }), document.getElementById('composer'))
        strip.hidden = false
        strip.innerHTML = '<span class="oc-label">This session</span><span class="oc-cells"></span><span class="oc-sum"><span class="ok"><b>0</b> passed</span><span class="bad"><b>0</b> failed</span></span>'
      })
      await page.evaluate(showKeyboard, [{ height: visible, offsetTop: 0 }, 'resize'] as const)
      await page.keyboard.type(Array.from({ length: 10 }, (_, line) => `line ${line + 1}`).join('\n'))
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
      const box = await page.evaluate(() => {
        const message = document.getElementById('message') as HTMLTextAreaElement
        const rect = message.getBoundingClientRect()
        const form = document.getElementById('composer')!.getBoundingClientRect()
        return { formBottom: Math.round(form.bottom), height: Math.round(rect.height), caretVisible: message.scrollTop + message.clientHeight >= message.scrollHeight - parseFloat(getComputedStyle(message).lineHeight) }
      })
      expect(box.formBottom).toBeLessThanOrEqual(visible)
      expect(box.height).toBeGreaterThanOrEqual(38)
      expect(box.caretVisible).toBe(true)

      await page.evaluate(showKeyboard, [null, 'resize'] as const)
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
      expect(await page.evaluate(() => [document.documentElement.hasAttribute('data-keyboard'), Math.round(document.getElementById('message')!.getBoundingClientRect().height)])).toEqual([false, 138])
      await page.context().close()
    })
  }

  for (const [visible, caretLine] of [[280, 10], [339, 10], [280, 3]] as const) {
    test(`a ten-line draft written before the keyboard opens keeps its caret on line ${caretLine} in view at ${visible}px visible`, async () => {
      const page = await open(DUO_OPEN, 'chat')
      await page.keyboard.type(Array.from({ length: 10 }, (_, line) => `line ${line + 1}`).join('\n'))
      await page.evaluate((caretLine) => {
        const box = document.getElementById('message') as HTMLTextAreaElement
        const at = box.value.split('\n').slice(0, caretLine).join('\n').length
        box.setSelectionRange(at, at)
        box.scrollTop = caretLine === 10 ? 0 : box.scrollHeight
      }, caretLine)
      await page.evaluate(showKeyboard, [{ height: visible, offsetTop: 0 }, 'resize'] as const)
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
      const view = await page.evaluate((caretLine) => {
        const box = document.getElementById('message') as HTMLTextAreaElement
        const style = getComputedStyle(box)
        const line = parseFloat(style.lineHeight)
        const caretTop = parseFloat(style.paddingTop) + (caretLine - 1) * line
        return { shrunk: box.clientHeight < box.scrollHeight, caretInView: caretTop >= box.scrollTop - 1 && caretTop + line <= box.scrollTop + box.clientHeight + 1 }
      }, caretLine)
      expect(view).toEqual({ shrunk: true, caretInView: true })
      await page.context().close()
    })
  }

  test('in a split with a chat pane active, the keyboard never scrolls the page back; a terminal pane still does', async () => {
    const page = await open(PHONE, 'home')
    await page.evaluate(() => {
      document.body.dataset.live = 'true'
      document.getElementById('live')!.dataset.active = 'chat'
    })
    await page.evaluate(() => new Promise(done => requestAnimationFrame(done)))
    const chat = await page.evaluate(showKeyboard, [{ height: 621, offsetTop: 300 }, 'scroll'] as const)
    expect({ scrollCalls: chat.scrollCalls, top: await page.evaluate(() => document.documentElement.style.getPropertyValue('--vvt')) }).toEqual({ scrollCalls: 0, top: '300px' })

    await page.evaluate(() => { document.getElementById('live')!.dataset.active = 'terminal' })
    await page.evaluate(() => new Promise(done => requestAnimationFrame(done)))
    const terminal = await page.evaluate(showKeyboard, [{ height: 621, offsetTop: 300 }, 'scroll'] as const)
    expect(terminal.scrollCalls).toBeGreaterThan(0)
    await page.context().close()
  })

  test('a chat pane drops its keyboard sizing when the whole window becomes desktop-sized', async () => {
    const context = await browser.newContext({ viewport: { width: 669, height: 951 }, hasTouch: true })
    const page = await context.newPage()
    await page.goto(base, { waitUntil: 'load' })
    await page.evaluate(() => {
      const frame = Object.assign(document.createElement('iframe'), { id: 'pane', src: '/?chat=pane-probe&pane=1' })
      Object.assign(frame.style, { position: 'fixed', left: '0', top: '0', width: '400px', height: '600px', zIndex: '999' })
      document.body.append(frame)
    })
    const paneHeight = () => page.evaluate(() => (document.getElementById('pane') as HTMLIFrameElement).contentDocument?.documentElement?.style.getPropertyValue('--vvh') ?? null)
    await page.waitForFunction(() => ((document.getElementById('pane') as HTMLIFrameElement).contentDocument?.documentElement?.style.getPropertyValue('--vvh') ?? '') !== '')
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.waitForFunction(() => (document.getElementById('pane') as HTMLIFrameElement).contentDocument?.documentElement?.style.getPropertyValue('--vvh') === '', undefined, { timeout: 3000 }).catch(() => {})
    expect(await paneHeight()).toBe('')
    await context.close()
  })

  test('desktop at 1440x900 never sizes, moves or scrolls the page for the keyboard', async () => {
    const page = await open(DESKTOP, 'chat')
    const fit = await page.evaluate(showKeyboard, [{ height: 570, offsetTop: 300 }, 'scroll'] as const)
    const vars = await page.evaluate(() => [document.documentElement.style.getPropertyValue('--vvh'), document.documentElement.style.getPropertyValue('--vvt')])
    expect(vars).toEqual(['', ''])
    expect(fit).toMatchObject({ canvasTop: 0, canvasBottom: 900, scrollCalls: 0 })
    await page.context().close()
  })
})
